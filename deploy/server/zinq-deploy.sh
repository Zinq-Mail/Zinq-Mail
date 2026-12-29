#!/bin/bash
# Updates Zinq Mail without downtime. Explained in UPDATES.md.
#   zinq-deploy.sh            get main from GitHub, build it, switch to it
#   zinq-deploy.sh rollback   go back to the version that ran before
#
# Order: build, try the new version beside the running one, move visitors to
# it, replace the old containers, move visitors back. Anything that fails
# before the move leaves the running version untouched.
set -uo pipefail

APP=${ZINQ_APP_DIR:-/opt/zinq/app}
LOG=${ZINQ_DEPLOY_LOG:-/root/zinq-deploy.log}
CHECK_HOST=${ZINQ_CHECK_HOST:-app.zinqmail.com}
CADDY=zinq-caddy
NEXT=zinq-web-next
TRIAL=zinq-mail-trial
MODE=${1:-deploy}
G="git -c safe.directory=$APP"

say() { echo "== $(date -u +%H:%M:%S) $*"; }
die() { echo "FAIL $*"; exit 1; }

# wait_for <seconds> <command...>
wait_for() {
  local until=$((SECONDS + $1)); shift
  until "$@" >/dev/null 2>&1; do
    [ $SECONDS -ge $until ] && return 1
    sleep 0.5
  done
}

# --- Checks ------------------------------------------------------------------

# Database reachable, sign-in page renders, and one of its files loads.
web_ok() {
  docker exec -e H="Host: $CHECK_HOST" "$1" sh -c '
    set -e
    u=http://$(hostname):3000 # works whether the server listens on every address or only its own
    wget -T 5 -qO- $u/api/health | grep -q "\"status\":\"ok\""
    f=$(wget -T 10 -qO- --header "$H" $u/login | grep -oE "/_next/static/[^\"\\ ]+\.js" | head -1)
    [ -n "$f" ] && wget -T 5 -qO /dev/null --header "$H" "$u$f"'
}
# Healthy and not told to drain since it started.
takes_work() {
  web_ok "$1" >/dev/null 2>&1 &&
    ! docker logs --since "$(docker inspect -f '{{.State.StartedAt}}' "$1")" "$1" 2>&1 | grep -q 'Zinq Web. Drained'
}
# A server that just started is slow on the first visit to each page, so visit
# the busiest ones before people do (not signed in: the answer doesn't matter).
warm_up() {
  docker exec -e H="Host: $CHECK_HOST" "$1" sh -c '
    for i in 1 2 3 4 5 6 7 8; do
      for p in /login /api/health /api/messages /api/mailbox/events /api/auth/me /api/settings/preferences; do
        wget -T 5 -qO /dev/null --header "$H" "http://$(hostname):3000$p" &
      done; wait
    done' >/dev/null 2>&1
}
mail_ok() { docker exec "$1" node scripts/mail-healthcheck.mjs; }
visitors_ok() {
  curl -skf -m 10 --resolve "$CHECK_HOST:443:127.0.0.1" "https://$CHECK_HOST/api/health" | grep -q '"status":"ok"'
}
running() { [ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null)" = true ]; }

# --- Steps -------------------------------------------------------------------

# Caddy swaps its settings without dropping requests. A Caddy restart always
# goes back to the normal container (the default in the Caddyfile).
visitors_to() {
  docker exec -e ZINQ_WEB_UPSTREAM="$1:3000" $CADDY \
    caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile 2>&1 | grep -iE 'error|invalid'
  [ "${PIPESTATUS[0]}" = 0 ]
}

# Finish what the old web container is doing (scheduled sends, open requests).
drain_web() {
  local since; since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  docker kill -s USR2 "$1" >/dev/null 2>&1
  wait_for 30 sh -c "docker logs --since $since $1 2>&1 | grep -q 'Zinq Web. Drained'" || true
}

image_of() { echo "$PROJECT-$1:$2"; }
SERVICES="web mail worker backup"

use_images() { # use_images <from tag> <to tag> <service...>
  local from=$1 to=$2 s; shift 2
  for s in "$@"; do docker tag "$(image_of "$s" "$from")" "$(image_of "$s" "$to")" || return 1; done
}

# Stop before visitors were moved: the running version stays as it is, and the
# names point at it again so a later restart can't start the refused version.
undo() {
  docker rm -f $TRIAL >/dev/null 2>&1
  [ "$COVERED" = 0 ] && docker rm -f $NEXT >/dev/null 2>&1
  use_images running latest $SERVICES
  die "$*. Nothing changed for visitors: the old version is still running."
}

main() {
  cd "$APP" || die "no $APP"

  if [ "${ZINQ_DEPLOY_STAGE:-}" != run ]; then
    exec 9>/tmp/zinq-deploy.lock
    flock -n 9 || { echo 'another deploy is running'; exit 1; }
    exec >"$LOG" 2>&1
    say "start: $MODE"
    if [ "$MODE" = deploy ]; then
      say "before: $($G rev-parse --short HEAD)"
      $G fetch origin main || die "fetch"
      # Local edits that are identical to what is on GitHub are safe to drop.
      for f in $($G diff --name-only); do
        if $G show origin/main:"$f" 2>/dev/null | cmp -s - "$f"; then $G checkout -- "$f"; fi
      done
      $G merge --ff-only origin/main || { $G status --short; die "the server copy differs from GitHub, nothing deployed"; }
      say "after: $($G rev-parse --short HEAD)"
      $G status --short
    fi
    # Go on with the script that belongs to the version being deployed.
    ZINQ_DEPLOY_STAGE=run exec bash "$APP/deploy/server/zinq-deploy.sh" "$MODE"
  fi

  PROJECT=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' zinq-web) || die "zinq-web is missing"
  docker exec $CADDY grep -q ZINQ_WEB_UPSTREAM /etc/caddy/Caddyfile || die "the live Caddyfile has no ZINQ_WEB_UPSTREAM yet (see UPDATES.md)"

  # Mail imports run inside the web container and stop when it is replaced.
  local imports
  imports=$(docker exec zinq-postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "SELECT count(*) FROM migration_jobs WHERE status = '"'running'"' AND updated_at::timestamp > (now() AT TIME ZONE '"'UTC'"') - interval '"'3 minutes'"'"' 2>/dev/null)
  if [ "${imports:-0}" -gt 0 ] && [ ! -e /root/zinq-deploy-anyway ]; then
    die "$imports mail import(s) running. Try again later, or create /root/zinq-deploy-anyway to stop them (they can be continued)."
  fi
  rm -f /root/zinq-deploy-anyway

  docker ps -a --format '{{.Names}}' | grep -E '^[0-9a-f]{12}_zinq-' | xargs -r docker rm -f
  docker rm -f $TRIAL >/dev/null 2>&1

  # Left over from a run that was cut off half way. Whichever container still
  # takes new work serves the visitors while this run starts over.
  COVERED=0
  if takes_work $NEXT; then
    say "the last update was cut off: visitors stay on $NEXT until zinq-web is replaced"
    visitors_to $NEXT && COVERED=1
  fi
  if [ $COVERED = 0 ]; then
    visitors_to zinq-web || die "Caddy refused its settings"
    docker rm -f $NEXT >/dev/null 2>&1
  fi

  local s
  for s in $SERVICES; do
    docker tag "$(docker inspect -f '{{.Image}}' "zinq-$s")" "$(image_of "$s" running)" || die "tag $s"
  done
  if [ "$MODE" = rollback ]; then
    use_images previous latest $SERVICES || undo "no earlier version is stored"
  else
    say "build"
    docker compose build 2>&1 | tail -8 || undo "build"
  fi

  say "try the new version beside the running one"
  docker compose run -d --no-deps --name $TRIAL -e ZINQ_TRIAL_START=true mail >/dev/null || undo "mail trial did not start"
  if [ $COVERED = 0 ]; then
    docker compose run -d --no-deps --name $NEXT web >/dev/null || undo "web trial did not start"
    docker update --restart unless-stopped $NEXT >/dev/null
    wait_for 90 web_ok $NEXT || { docker logs --tail 30 $NEXT; undo "the new web version did not pass its checks"; }
  fi
  wait_for 60 mail_ok $TRIAL || { docker logs --tail 30 $TRIAL; undo "the new mail version did not pass its checks"; }
  docker rm -f $TRIAL >/dev/null

  if [ $COVERED = 0 ]; then
    warm_up $NEXT
    say "visitors move to the new version"
    if ! visitors_to $NEXT || ! wait_for 10 visitors_ok; then
      visitors_to zinq-web
      undo "visitors could not reach the new version"
    fi
  fi

  say "replace zinq-web"
  drain_web zinq-web
  docker compose up -d --no-deps --no-build --force-recreate web 2>&1 | tail -3
  if ! wait_for 90 web_ok zinq-web; then
    docker logs --tail 30 zinq-web
    die "zinq-web did not come back. Visitors stay on $NEXT, which works. Run this again or roll back."
  fi
  warm_up zinq-web
  say "visitors move back to zinq-web"
  visitors_to zinq-web || die "Caddy refused to move back. Visitors stay on $NEXT, which works."
  if ! wait_for 10 visitors_ok; then
    visitors_to $NEXT
    die "zinq-web is not reachable through Caddy. Visitors stay on $NEXT, which works."
  fi
  drain_web $NEXT
  docker stop -t 60 $NEXT >/dev/null; docker rm $NEXT >/dev/null

  # One process owns the mail ports, so this one is a quick swap. Messages in
  # progress are finished first, and the mail edge holds new connections.
  say "replace zinq-mail"
  local t0=$SECONDS
  docker compose up -d --no-deps --no-build mail 2>&1 | tail -3
  if wait_for 60 mail_ok zinq-mail; then
    say "mail is back after $((SECONDS - t0)) s at most"
  else
    docker logs --tail 30 zinq-mail
    use_images running latest mail
    docker compose up -d --no-deps --no-build mail 2>&1 | tail -3
    wait_for 60 mail_ok zinq-mail && die "the new mail version failed, the old one is back. Web is on the new version."
    die "MAIL IS DOWN: neither version starts"
  fi

  say "replace the background jobs"
  wait_for 1800 sh -c '! docker top zinq-backup | grep -qE "pg_dump|backup\.ts"' || say "a backup was still running after 30 minutes"
  docker compose up -d --no-deps --no-build worker backup 2>&1 | tail -4

  # Kept for "rollback". Only now, so a failed update can't overwrite it.
  if [ "$(docker inspect -f '{{.Id}}' "$(image_of web running)")" != "$(docker inspect -f '{{.Id}}' "$(image_of web latest)")" ]; then
    use_images running previous $SERVICES
  fi

  # Everything else, only where its settings changed. Never the database: a
  # restart there stops web and mail, so that is a planned step on its own.
  docker compose up -d --no-build $(docker compose config --services | grep -vx postgres) 2>&1 | grep -E 'Recreate|Started|rror'

  sleep 5
  docker ps --format '{{.Names}}\t{{.Status}}'
  running zinq-worker && [ "$(docker inspect -f '{{.RestartCount}}' zinq-worker)" = 0 ] || die "zinq-worker keeps stopping: $(docker logs --tail 5 zinq-worker 2>&1)"
  visitors_ok || die "final check through Caddy"
  docker image prune -f >/dev/null 2>&1
  docker builder prune -f --filter "until=48h" >/dev/null 2>&1
  say "done, no errors"
}

main "$@"; exit

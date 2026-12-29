# Updating the live server without downtime

`deploy/server/zinq-deploy.sh` (run on the server as `/root/zinq-deploy.sh`,
log in `/root/zinq-deploy.log`) updates the app while people use it.

## What happens

1. Get `main`, build it. The running version is not touched.
2. Start the new web and mail versions beside the running ones and check them:
   database, sign-in page, mail ports. If a check fails, they are removed and
   nothing changes for anyone.
3. Caddy sends visitors to the new web container (`zinq-web-next`). Requests
   already in progress finish on the old one.
4. The old web container finishes its work, is replaced by the new version, and
   visitors move back to it.
5. `zinq-mail` is swapped. It owns the mail ports, so this is a gap of a few
   seconds: messages in progress finish first, and the mail edge holds new
   connections (`retries` in `deploy/mail-edge/haproxy.cfg`). Mail apps
   reconnect by themselves. If the new version does not start, the old one is
   put back.
6. The background jobs finish what they are doing and are replaced.

The database is never restarted by an update. New Postgres images are a planned
step of their own: `docker compose up -d postgres`.

## Going back

    zinq-deploy.sh rollback

Switches to the version that ran before, in the same way. The database keeps
its new columns; the old version ignores them. The next normal update goes to
`main` again, so fix or revert the change there first.

## Rules for code

- Old and new run together for a minute. Database changes only add: new tables,
  new columns with a default. Remove or rename in a later release, once nothing
  uses the old name (`tests/smooth-updates.test.ts` checks this).
- A loop that claims work from the database checks `isDraining()` before each
  item and wraps the run in `trackWork()` (`src/lib/shutdown.ts`).
- Mail imports run inside the web container and stop when it is replaced, so
  the script refuses to start while one is running. `touch
  /root/zinq-deploy-anyway` skips that once.

## First-time setup

- `/opt/zinq/Caddyfile` must use `{$ZINQ_WEB_UPSTREAM:web:3000}` like the copy
  here. Write the file in place (it is mounted as a single file), then
  `caddy validate` and `caddy reload`.
- `/root/zinq-deploy.sh` is only:
  `exec bash /opt/zinq/app/deploy/server/zinq-deploy.sh "$@"`
- The edge needs `retries 45` and `timeout connect 3s`; check with
  `haproxy -c -f /etc/haproxy/haproxy.cfg`, then `systemctl reload haproxy`.

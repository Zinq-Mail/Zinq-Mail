# Zinq Mail roadmap

One codebase, three editions, chosen with `ZINQ_EDITION`:

1. **Self-hosted** (`community`): free under AGPL-3.0, on your own server.
2. **Zinq Free** (`free`): a personal address on `@zinqmail.app` or `@zinq.im`, with a $2/month upgrade, billed yearly.
3. **Zinq Cloud** (`cloud`): hosted email for teams on their own domain, at one flat price per team size.

## Done

**Mail server**
- SMTP, submission and IMAP with push, app passwords, and automatic setup for mail apps
- SPF, DKIM and DMARC, both checking and signing, with DMARC reports
- Retry queue with bounce notices, sending through a relay, Mailgun or directly
- Spam scoring that learns, phishing warnings, ClamAV virus scanning

**Webmail**
- Conversations, search, labels, pins, mute, snooze, templates, scheduled send, undo send
- Rich-text writing with inline pictures, designed signatures, password-protected emails
- Screener, blocked and safe senders, throwaway addresses, tracker and remote image blocking
- Email translation and optional AI help
- 17 languages, light and dark mode in nine colours

**Calendar, contacts and tasks**
- Repeating events, guests, reminders, and answering invites from the inbox
- Booking pages with Google Meet and Zoom links
- CalDAV and CardDAV sync, contact groups

**Teams**
- Organisations, roles, shared inboxes, aliases, groups, mailbox delegation
- Imports from Google Workspace, Microsoft 365, Zoho, any IMAP server, `.mbox` and `.eml`
- One-click DNS setup through Domain Connect and Cloudflare
- Company logo, colour and signature
- Single sign-on, SCIM, audit logs, retention and legal hold

**Security**
- Two-step sign-in with recovery codes, passkeys, sign-in alerts, IP allowlists
- OpenPGP, S/MIME signature checks, optional zero-knowledge mode

**Running it**
- PostgreSQL or SQLite, local disk or S3-compatible storage in the US or EU
- Nightly checked backups and restore
- MCP server and API for other apps

## Next

- Run the PostgreSQL smoke suites in CI, so SQL that only works on SQLite can't ship

Have an idea? [Open a feature request](https://github.com/Zinq-Mail/Zinq-Mail/issues/new?template=feature_request.md).

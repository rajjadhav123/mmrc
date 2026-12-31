# Running MMRC Café in production

## Server and HTTPS
- Windows Server or Linux with Node.js 26 and PostgreSQL 18. Keep the database port closed to other machines.
- Put IIS (with URL Rewrite + ARR) or Nginx in front with the HTTPS certificate, forwarding to `http://localhost:3000`
  with `X-Forwarded-Proto`, and set `TRUST_PROXY=1`. Do not buffer `/api/events` (live screen).
  Nginx: `proxy_set_header X-Forwarded-Proto $scheme; proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`
- `.env`: `NODE_ENV=production`, `APP_BASE_URL=https://...`, strong database passwords. Readable only by the service account.
  In production the test sign-in refuses to start and cookies are only sent over https.
- Build once (`npm run build`), then run `npm run serve` as a service that restarts itself
  (Windows: NSSM or Task Scheduler "at startup"; Linux: systemd with `Restart=always`). Health check: `GET /health`.

## Microsoft 365 sign-in (ask IT)
Register an app in Entra ID: web redirect URI `APP_BASE_URL/auth/callback`, a client secret (lasts at most 24 months: diary it).
Set `ENTRA_*` and `ADMIN_EMAIL`, restart. Employees on HR's list sign in with their office email.
When it works for everyone, set `EMPLOYEE_PASSWORD_LOGIN=false`.

## Email
Create one mailbox (for example `cafe-noreply@`), give the app the Graph **Mail.Send** application permission limited
to that mailbox (application access policy), set `MAIL_FROM`. Until then email waits in a queue, and no verbal
request is ever auto-approved.

## Backups
The app runs `pg_dump` every night into `BACKUP_DIR` (use another machine) and keeps 30 daily and 12 monthly copies.
For point-in-time recovery IT should also enable WAL archiving (`archive_mode=on` with an `archive_command` to that
machine) and take a weekly `pg_basebackup`. Every quarter run `npm run restore-test`.
Also keep a copy of `.env` (`HASH_SECRET`) somewhere safe: without it no password or PIN can be checked.

## Monitoring and upkeep
- HR → **Health**: last backup, email, failing jobs, disk, balance check. Balance mismatches email all admins.
- Monthly: OS, Node and npm security updates (`npm audit`), check disk and backups.
- Logs: `LOG_DIR`, one file a day, 185 days. Keep the server clock synced (NIC/NPL NTP for CERT-In).

## Upgrading the app
Back up, extract the new version into a new folder, copy `.env` and `data/`, `npm install`, `npm run migrate`, restart.

## Before go-live (from the master document)
Security audit if GIGW applies, privacy notice (see DECISIONS.md), load test on the real server, restore test,
user acceptance by HR, the caterer and 10 employees, then the pilot alongside paper coupons.

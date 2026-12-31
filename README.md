# MMRC Café

Digital food and tea/coffee tokens for MMRCL, built to the Master Project Document v3.0 plus HR’s v9 changes (docs/DECISIONS.md).
You need Node.js 26 LTS (22.12 or newer works) and PostgreSQL 18.

## New install (Command Prompt in this folder)

    npm install
    npm run setup     # asks your PostgreSQL password, prints a temporary admin password
    npm start         # builds the web app and starts it: http://localhost:3000

## Upgrading from v8 to v9 (your data is kept)

1. Stop the app and back up the database: `npm run backup` (or `pg_dump -Fc -U postgres cafe > before-v9.dump`).
2. Extract v9 into a **new** folder. Copy the old `.env` **and the `data` folder** (menu photos) into it.
3. `npm install`, then `npm run migrate`, then `npm start`. Only `008_v9.sql` runs; it adds columns and one table.
4. Each canteen uploads its GPay / PhonePe QR under **QR codes**; HR approves it under **Vendors**.

To go back, restore the backup and start v8 again.

## Upgrading from v6 (your data is kept)

1. Back up the database first: `pg_dump -Fc -U postgres cafe > before-v7.dump`
2. Extract v7 into a **new** folder (do not copy it over v6).
3. Copy the old `.env` into it. Without it, existing passwords and PINs stop working.
4. `npm install`, then `npm run migrate`, then `npm start`.

`migrate` adds the new tables, keeps all users, wallets and orders, adds push and backup settings to `.env`,
and removes `ENABLE_TEST_LOGIN` (the v6 setting let anyone sign in as a Microsoft user without a password).

## First run, in order

1. Sign in as `admin` and set your own password.
2. **Vendors**: add the caterer, then **Go live now**. Print the poster from **Print poster**.
3. Caterer signs in (tablet): **Items** → propose dishes and tea/coffee. HR approves them under **Items**.
4. Caterer: **Menu** → publish today's items.
5. **Employees**: add or import from Excel. **Support staff**: add, then give a phone code or a Café Card.
6. **Settings**: serving hours, holidays and a second admin.

## Trying it on a phone

QR codes contain `APP_BASE_URL`. For a trial on office Wi-Fi set it to `http://<this-PC's-IP>:3000` and restart.
The in-app camera needs **https**; over plain http, type the 6-letter counter code instead.
For real use, follow `docs/RUNBOOK.md`.

## Checks

    npm test                 # all section 29 tests, on a throwaway database (cafe_test)
    npm run typecheck
    npm run loadtest -- 30   # 30 payments in the same second (throwaway database)
    npm run backup           # pg_dump into BACKUP_DIR
    npm run restore-test     # restores the newest backup into a scratch database and checks balances

The backup tests need `pg_dump` of the same major version as the server (set `PG_BIN`).

## Layout

`src/` server (money moves only through `money.ts`), `client/src/` web app, `migrations/`, `tests/`, `docs/`.
To show the official MMRC logo, put the file (with permission) at `client/public/logo.png` and rebuild.

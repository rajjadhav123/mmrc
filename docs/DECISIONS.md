# Decision and change log (master document section 31)

## Needs HR/IT agreement
| Topic | What was built | Why / to decide |
|---|---|---|
| Employee sign-in | Microsoft 365 is built; until it is registered, employees use a User ID and password (kept from v6) | Section 12 says Microsoft only. Decide when to set `EMPLOYEE_PASSWORD_LOGIN=false` |
| All REC items and CONFIRM defaults | Built as admin settings with the document's defaults | HR has not approved section 5 yet |
| Serving hours | No limit until HR sets hours | The document gives no default hours |
| Weekly off days | Saturday and Sunday (setting) | Used only to delay auto-approval |
| Privacy notice and retention | Not written by the app; records are kept | Legal team (DPDP Rules apply from 13 May 2027) |

## Choices where the document is silent
- Auto-approval is also never sooner after the email than on the normal timeline (23 hours), so a late email
  cannot cause an instant charge. A phone-only person with no email is never auto-approved; HR is alerted.
- A verbal request held for HR review (if HR adds a REVIEW rule for it) waits before the employee is asked.
- On a vendor switch: open cabin orders are refunded, held payments released, changes and rejections the old vendor
  can no longer answer go to HR, and pending requests stay with the employee.
- A closed vendor can read its history and settlement but not change anything.
- A scheduled switch is carried out by the job worker (within 30 seconds of the time chosen).
- A paid order older than 15 minutes can still be marked served from the counter screen after a second tap.
- Pickup codes: five wrong tries pause that order for 15 minutes.
- After a PIN is lost, a password or Microsoft user can set a new one within 5 minutes of signing in again.
- Activation codes are only for support staff without a password (v6 let HR take over any password account).
- Menu photos are re-encoded to WebP; approved items keep their name (retire and create a new one).

## Not built (later ideas in the document)
SMS (needs DLT registration), fingerprint unlock, forecasting, pre-booking, ratings, Teams messages,
screens for more than one canteen. Caterer and HR screens are in English; Hindi and Marathi cover sign-in,
employee and card wording (please have a native speaker check them).

## v9 changes (28 Dec 2026): HR change request
Approved by HR (record the approver's name and date here, then update the master document, which these replace:
sections 3 "no real money or UPI", 6 rule 4, 8.3, 13.3 and tests T2, T3, T4).
- The item's own wallet pays first, then the other wallet (food ↔ tea/coffee, also for Sodexo / Pluxee holders).
- What neither wallet has is the employee's own to pay to the caterer, now or later, order by order. It never touches
  wallets or the ledger, so MMRC's settlement with the vendor does not include it. The credit risk is the caterer's.
- A due is created only with the employee's own PIN. Helper (verbal) orders stay tokens-only.
- "I have paid" is only a claim; the caterer confirms. The app cannot see UPI payments.
- The caterer's UPI QR is shown only after HR approves it. No "open GPay" button: NPCI bars app-launch payments to
  personal UPI IDs and unverified offline merchants.
- Optional limit on what one person may owe (Settings, off by default). Tea/coffee limits count token money only.
- Cabin orders have an "Out for delivery" step.
- Employees see their own Café Card; HR can print all at once. Cards issued before v9 keep working but cannot be shown
  (only a hash was stored). The card does not work while the server is down: use the paper sheet.

## v8 changes (26 Dec 2026)
- Unanswered verbal requests (section 15): after the auto-approval time HR may move one to Disputes and decide the amount.
  New rule, agreed by HR. Record the approver's name here and add it to the master document.
- A vendor can have several counter logins (section 14). HR can add them and reset their passwords.
- Email is retried for 30 days (at most hourly) instead of being dropped after 10 tries.

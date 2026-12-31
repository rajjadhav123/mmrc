# Requirement → code → test
| Requirement | Code | Test |
|---|---|---|
| G1 stack, G2 Microsoft sign-in | auth-routes.ts | access: Microsoft sign-in |
| G3, G4, G5 wallets, Sodexo, refill | money.ts, settings | money T1-T4 (T2-T4 as changed in v9), T11; admin: tokens |
| G6, G7 QR, menu, cart, cabin/pickup | counter.ts, orders.ts, menu.ts, scan.tsx | money, orders T18 |
| G8 verbal orders | requests.ts, jobs.ts | requests T12-T17 |
| G9 balances and history | employee.ts, export.ts | admin: reports |
| G10 caterer | caterer.ts, caterer.tsx | card, orders |
| G11, G15 HR and support staff | people.ts, hr.ts, admin.tsx | admin, access T33, card T34-T36 |
| G12 vendor change | vendor.ts | vendor T19, T20 |
| G16 one session | auth.ts, events.ts | access T31, T32 |
| G17 colour confirmation | card.tsx | card T36, browser run |
| G18 unusual payments | risk.ts | risk T28-T30, money T27 |
| G19 unique transaction | migrations 005/007 | money T5 |
| Golden rules | database constraints, money.ts | money, golden, restart T22-T23, backup T25 |
| v9: other wallet covers, then the employee pays | money.ts `split`, orders.ts | v9: own money after the tokens; money T2-T4, T6-T8 |
| v9: outstanding, pay order by order, list to collect, UPI QR | dues.ts, own.tsx, caterer.tsx | v9: claims, returns, downloads, QR approval |
| v9: out for delivery, progress bar | orders.ts, card.tsx | v9: delivery status |
| v9: own Café Card, print all | cards.ts, own.tsx | v9: Café Card |

# Tarish Core

Tarish Core carries the full Arabic-first AccPro accounting workflow in a local Windows desktop app, with Tarish Core's existing green/lime palette and T mark.

## Features

- Daily and monthly accounting, insurance, transaction history, void/restore, and PDF/Excel reports
- Debts and repayment history
- Worker profiles, attendance, payroll, adjustments, and advances
- Recurring transactions, scheduled Telegram reports, and invoice creation/settings
- Local SQLite storage; remote account/server mode is disabled
- Dashboard balances, monthly cards, debt totals, transaction rows, and recurring summaries refresh automatically while the dashboard is open
- App accent color can be selected in settings and is saved with the app settings

## Development

```powershell
npm install
npm run desktop:dev
```

Run the API and Vite separately with `npm run server` and `npm run dev` when needed.

## Build and validate

```powershell
npm run build
npm run build:server
npm run lint
npm test
npm run dist
```

The desktop app stores its active database under `%APPDATA%\Tarish Core\data`. On first launch, compatible settings, transactions, debt entries, and workers are copied from the old `tarish-core.sqlite`. The old file is left in place unchanged as a backup, including invoice and payroll history that does not have a matching AccPro record format.

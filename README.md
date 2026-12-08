# Tarish Core

Tarish Core carries the full Arabic-first AccPro accounting workflow in a Windows desktop app, with Tarish Core's existing green/lime palette and T mark. It supports both local SQLite data and an authenticated central server for teams.

## Features

- Daily and monthly accounting, insurance, transaction history, void/restore, and PDF/Excel reports
- Debts and repayment history
- Worker profiles, attendance, payroll, adjustments, and advances
- Recurring transactions, scheduled Telegram reports, and invoice creation/settings
- Local SQLite storage or a hosted SQLite server with HTTPS, login, per-profile access, and a global administrator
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

## Hosted server

The app can connect to a Tarish Core API hosted on an Ubuntu VM. Use HTTPS (for example `https://tarish.iq`), not an unencrypted public IP. Check the API at [https://tarish.iq/api/instance](https://tarish.iq/api/instance); after deployment it should return JSON containing `"hosted": true`. If it returns an HTML page or 404, the API service or HTTPS proxy is not configured correctly. The first server account is a global administrator; the administrator can access every financial profile and create staff accounts scoped to individual profiles. See [deploy/README.md](./deploy/README.md) for the Gcore Ubuntu deployment, HTTPS, and existing-data migration steps.

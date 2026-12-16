# Backlog and status

## First technical milestone

| Item | Status |
| --- | --- |
| Electron app with React workspace | Done |
| Node.js service layer | Done |
| In-house C++ addon | Done |
| In-house driver (MySQL) | Done, see driver limits |
| Second driver (PostgreSQL) | Done, see driver limits |
| Secure credential storage | Done; verified on Windows only |
| Automated tests | Done |
| Cross-platform build validation | Done: CI builds, tests and starts the app on Windows, Linux and macOS |

## API Studio

| Item | Status |
| --- | --- |
| In-house HTTP/1.1 and HTTPS engine | Done, see engine limits |
| Requests, environments, saved requests, history | Done, first version |
| In-house WebSocket engine and live sessions | Done, see engine limits |

## Servers

| Item | Status |
| --- | --- |
| In-house SSH and SFTP engine | Done, see engine limits |
| Terminal, remote files, transfers, host key trust | Done, first version |
| Tunnelling | Not started |

## Remaining MVP (plan section 11.1), in suggested order

1. Verify password saving on macOS and Linux, and run the UI test in CI
2. API Studio: the rest of [the list](../api-studio/overview.md) (import/export, assertions, more auth)
3. SSH tunnelling, including for database connections
4. SQL, JSON and CSV import/export with streaming
5. AI provider setup, SQL assistance, API debugging (metadata only by default)
6. Prepared statements, editable results, schema-aware completion
7. Application shell: settings, notifications, resizable Atlas
8. Signing, installers, icon and updates

Everything in plan phases 8, 9 and 11 comes after the MVP.

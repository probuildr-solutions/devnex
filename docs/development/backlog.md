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

## Remaining MVP (plan section 11.1), in suggested order

1. Verify password saving on macOS and Linux, and run the UI test in CI
2. API Studio: the rest of [the list](../api-studio/overview.md) (import/export, assertions, more auth)
3. API Studio: WebSocket
4. SSH and SFTP, plus SSH tunnelling for database connections (audited crypto required)
5. SQL, JSON and CSV import/export with streaming
6. AI provider setup, SQL assistance, API debugging (metadata only by default)
7. Prepared statements, editable results, schema-aware completion
8. Application shell: settings, notifications, resizable Atlas
9. Signing, installers, icon and updates

Everything in plan phases 8, 9 and 11 comes after the MVP.

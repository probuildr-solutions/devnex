# Backlog and status

## First technical milestone

| Item | Status |
| --- | --- |
| Electron app with React workspace | Done |
| Node.js service layer | Done |
| In-house C++ addon | Done |
| In-house driver (MySQL) | Done, see driver limits |
| Secure credential storage | Done; verified on Windows only |
| Automated tests | Done |
| Cross-platform build validation | Done: CI builds, tests and starts the app on Windows, Linux and macOS |

## Remaining MVP (plan section 11.1), in suggested order

1. Verify password saving on macOS and Linux, and run the UI test in CI
2. PostgreSQL driver on the same contract
3. API Studio: in-house HTTP/1.1 engine, then requests, collections, environments
4. API Studio: WebSocket
5. SSH and SFTP, plus SSH tunnelling for database connections (audited crypto required)
6. SQL, JSON and CSV import/export with streaming
7. AI provider setup, SQL assistance, API debugging (metadata only by default)
8. MySQL prepared statements, editable results, schema-aware completion
9. Application shell: activity bar, resizable panels, settings, notifications
10. Signing, installers, icon and updates

Everything in plan phases 8, 9 and 11 comes after the MVP.

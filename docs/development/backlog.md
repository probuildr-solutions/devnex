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
| AI provider setup and SQL assistance | [Done, first version](../ai/overview.md) |
| Schema-aware completion in the SQL editor | Done, see below |
| SQL, JSON and CSV import and export | [Done, first version](../database-drivers/import-export.md) |
| Cross-platform build validation | CI removed for now. It last built and started the app on Windows and Linux; macOS not confirmed on recent commits |

## API Studio

| Item | Status |
| --- | --- |
| In-house HTTP/1.1 and HTTPS engine | Done, see engine limits |
| Requests, environments, saved requests with their calls | Done, first version |
| API key auth, import from cURL |  [Done, first version](../api-studio/overview.md) |
| OpenAPI 3 and Swagger 2 import (JSON) | [Done, first version](../api-studio/overview.md) |
| Postman collection import and export | [Done, first version](../api-studio/overview.md) |
| OAuth 2: client credentials and browser sign-in | [Done, first version](../api-studio/overview.md) |
| Request chaining: response values into variables | [Done, first version](../api-studio/overview.md) |
| Running a collection in order | [Done, first version](../api-studio/overview.md) |
| Comparing a response with the call before | [Done, first version](../api-studio/overview.md) |
| Reading JWTs in responses (no signature check) | [Done, first version](../api-studio/overview.md) |
| HAR import | [Done, first version](../api-studio/overview.md) |
| Copy as JavaScript, Python or PowerShell | [Done, first version](../api-studio/overview.md) |
| Global variables | [Done](../api-studio/overview.md) |
| Response checks and Copy as cURL | [Done, first version](../api-studio/overview.md) |
| In-house WebSocket engine and live sessions | Done, see engine limits |

## Servers

| Item | Status |
| --- | --- |
| In-house SSH and SFTP engine | Done, see engine limits |
| Terminal, remote files, transfers, host key trust | Done, first version |
| Local, remote and dynamic tunnels | Done |
| Database connections through SSH | Done |

## Remaining MVP (plan section 11.1), in suggested order

1. Password saving on macOS (it passed on Linux), and restoring CI, which is removed for now
2. API Studio: what is left of [the list](../api-studio/overview.md)
3. Prepared statements and editable results
4. Application shell: settings, notifications (the Atlas can already be resized)
5. Signing, installers, icon and updates

Everything in plan phases 8, 9 and 11 comes after the MVP.

Completion in the SQL editor offers keywords plus the tables of the chosen database, with their columns
after `table.`. Names load in the background when a database is chosen (up to 150 tables) and again after
a CREATE, ALTER, DROP or RENAME runs. It does not look at which tables a statement uses, so columns of a
table are offered only after `table.`, and aliases are not resolved.

# DevNex

A desktop IDE for developers. This repository currently holds the desktop shell, one in-house
C++ addon, in-house drivers for MySQL and PostgreSQL, and a first version of API Studio on an in-house
HTTP and WebSocket engines, and SSH with SFTP and tunnels.

## Requirements

- Node.js 22.18 or newer
- A C++17 toolchain and CMake
  - Windows: Visual Studio with "Desktop development with C++" (its bundled CMake is found automatically)
  - macOS: Xcode command line tools and CMake
  - Linux: g++, make and CMake

## Commands

| Command | What it does |
| --- | --- |
| `npm ci` | Install dependencies |
| `npm run dev` | Build everything and start the app |
| `npm test` | Unit tests (needs `npm run build:native` first) |
| `npm run typecheck` | Strict TypeScript check |
| `npm run smoke` | Start Electron and check renderer, IPC, database host, HTTP host and addon |
| `npm run package` | Unpacked application in `release/` |

See [testing](docs/development/testing.md) for tests against a real MySQL server.

## Layout

| Path | Contents |
| --- | --- |
| `apps/desktop/main` | Electron main process and application services |
| `apps/desktop/preload` | The only bridge exposed to the UI |
| `apps/desktop/renderer` | React and Tailwind workspace |
| `apps/desktop/db-host` | Utility process that runs database drivers |
| `apps/desktop/ssh-host` | Utility process for SSH shells and file transfers |
| `apps/desktop/http-host` | Utility process for API requests and WebSocket sessions |
| `native/src` | C++ addon: MySQL, PostgreSQL, HTTP and WebSocket parsing, Windows Credential Manager |
| `native/protocol-engines` | HTTP, WebSocket and SSH/SFTP engines |
| `native/database-drivers` | MySQL and PostgreSQL drivers |
| `packages/contracts` | Typed contracts and input schemas |
| `packages/core` | Local storage and credential vault |
| `packages/ai` | AI provider requests and prompts |
| `packages/import-export` | Streaming SQL, JSON and CSV readers, writers and jobs |

## Documentation

- [Architecture and decisions](docs/architecture/overview.md)
- [Design language](docs/design/current.md)
- [MySQL driver](docs/database-drivers/mysql.md)
- [PostgreSQL driver](docs/database-drivers/postgresql.md)
- [Import and export](docs/database-drivers/import-export.md)
- [AI assistance](docs/ai/overview.md)
- [API Studio](docs/api-studio/overview.md)
- [HTTP engine](native/protocol-engines/http/README.md)
- [WebSocket engine](native/protocol-engines/websocket/README.md)
- [Servers: SSH and SFTP](docs/remote/overview.md)
- [SSH engine](native/protocol-engines/ssh/README.md)
- [Security](docs/security/security.md)
- [Backlog and status](docs/development/backlog.md)

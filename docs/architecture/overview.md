# Architecture

```
Renderer (React, sandboxed)
   |  preload: fixed list of calls
Main process: validation, profiles, vault, confirmations
   |  message passing
Database host (utility process): MySQL and PostgreSQL sessions
   |  node:net / node:tls            \ Node-API
Database server                       C++ addon (framing, row decoding)
```

API requests take the same path through a second utility process, the HTTP host, which runs the
[HTTP engine](../../native/protocol-engines/http/README.md) and
[WebSocket engine](../../native/protocol-engines/websocket/README.md). Socket traffic is the one thing
pushed to the UI: the host batches it, main forwards it, and the preload exposes a single subscription.

SSH runs in a third utility process, the SSH host, with the
[SSH engine](../../native/protocol-engines/ssh/README.md). It is all TypeScript: the heavy work is
encryption, which already runs natively inside `node:crypto`.

## Decisions

**ADR-1: Sockets and authentication in TypeScript, parsing in C++.**
Packet framing and row decoding are the hot, binary-parsing paths, so they are native. Socket I/O
stays on Node's event loop, which gives TLS through OpenSSL, backpressure and cancellation without
writing that code in C++. Cryptography comes only from `node:crypto` and `node:tls`.

**ADR-2: Drivers run in an Electron utility process.**
A crash in a driver or the addon ends that process only; the next call starts a new one.

**ADR-3: Credentials.**
Windows uses Credential Manager through the addon. macOS and Linux use Electron `safeStorage`,
which keeps the encryption key in Keychain or Secret Service. This differs slightly from the plan
(the secret itself is an encrypted file, not a keychain item). DevNex refuses to save a password
when Linux has no Secret Service.

**ADR-4: Local metadata is JSON with atomic replace.**
Enough for profiles and 200 history entries. Saved requests and environments use it too.
Re-evaluate (SQLite) when collections grow or are imported; an in-house SQLite driver is on the plan.

**ADR-5: Node-API via `node-addon-api`, built with CMake (`cmake-js`).**
The binary is ABI-stable, so the same build loads in Node (tests) and Electron.

**ADR-6: Third-party code.**
No database driver or protocol client packages. Libraries in use: React, Tailwind, CodeMirror, Zod,
xterm.js (terminal drawing) and `node-addon-api`. New runtime dependencies need licence and security review.

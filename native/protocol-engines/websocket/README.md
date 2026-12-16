# WebSocket engine

WebSocket client (RFC 6455) written for DevNex: `node:net` / `node:tls` sockets, frames parsed in C++
(`native/src/ws_codec.cpp`), handshake response parsed by the HTTP parser.

## Interface

```ts
connectWebSocket(options, { message, close }, cancel?): Promise<{ protocol, send, close }>
```

## Behaviour

- `ws://` and `wss://` (TLS 1.2 or newer, verified unless switched off)
- Text and binary messages, fragmentation, ping answered with pong, close handshake
- The handshake is checked: accept key, upgrade headers, only an offered subprotocol, no extensions
- Protocol violations close the session with 1002, invalid UTF-8 with 1007, a message over 8 MiB with 1009
- Sending is refused once 16 MiB is waiting to be written
- Redirects are not followed

## Not yet

Compression (`permessage-deflate`), proxies, client certificates, sending binary from the UI,
automatic reconnection, keep-alive pings from the client.

## Tests

`tests/unit/websocket.test.ts`, including random input to the parser.

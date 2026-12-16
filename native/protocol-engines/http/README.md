# HTTP engine

HTTP/1.1 client written for DevNex: sockets and TLS from `node:net` / `node:tls`, response parsing in
C++ (`native/src/http_parser.cpp`). It does not use `node:http`, `fetch` or any client library.

## Interface

```ts
send(request: HttpRequest, cancel?: AbortSignal): Promise<HttpResponseData>
```

## Behaviour

- One connection per request (`Connection: close`); `HEAD`, chunked bodies, trailers and interim responses handled
- `gzip`, `deflate` and `br` decoding (`node:zlib`), with the output capped
- Limits: 64 KiB of headers, 4 KiB per chunk line, 10 MiB of body (marked as truncated), 30 s overall
- Redirects: at most 10. Across origins only a few harmless headers are kept, and a request body is
  never resent; the 3xx response is shown instead
- TLS 1.2 or newer, certificates verified unless switched off for the request
- `Content-Length`, `Transfer-Encoding`, `Connection`, `Upgrade` and `Expect` cannot be set by the user,
  and header values containing CR, LF or NUL are refused

## Error codes

`INVALID_URL`, `INVALID_REQUEST`, `PROTOCOL`, `TIMEOUT`, `CANCELLED`, `REDIRECTS`, `CONNECTION_LOST`,
`NETWORK`, or the operating system or TLS code (for example `ECONNREFUSED`).

## Not yet

HTTP/2, keep-alive, proxies, client certificates, cookie jar, request bodies from files, multipart,
saving binary responses, a DNS / connect / TLS timing breakdown.

## Tests

`tests/unit/http.test.ts` (parser, including mutated input; client against local HTTP and HTTPS
servers, the latter only where `openssl` is installed).

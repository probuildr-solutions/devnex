# PostgreSQL driver

Contract: `packages/contracts/driver.ts`. Code: `native/database-drivers/postgresql`.

## Supported

- Protocol 3.0, UTF-8
- SCRAM-SHA-256 (the server's proof is verified), MD5, and cleartext over TLS only
- TLS modes: disabled, preferred, required, verify
- One statement per run (extended query protocol), streamed rows with backpressure
- Messages up to 64 MiB
- Transactions; a COMMIT that the server turns into a rollback is reported as an error
- Cancellation through a cancel request, over TLS when the session uses it
- Metadata on a separate session
- `int8` and `numeric` are returned as strings; `bytea` as binary; dates, arrays and JSON as text

## Not yet supported

- Query parameters and named prepared statements
- `COPY` (refused with an error)
- SCRAM channel binding, GSSAPI, client certificates
- Full SASLprep for passwords (NFKC normalisation only)
- `LISTEN`/`NOTIFY` messages and server notices are ignored
- Unix sockets and SSH tunnelling

## Behaviour to know about

- A connection belongs to one database. Atlas lists its schemas; use another profile for another database.
- Choosing a schema in Atlas sets `search_path` to it (then `public`) before each run, which overrides a
  `SET search_path` typed by hand.
- Rows beyond `maxRows` are read and discarded.

## Tested against

PostgreSQL 18.7 (`postgres:18-alpine`), including TLS. CI, removed for now, ran 15, 16 and 18.

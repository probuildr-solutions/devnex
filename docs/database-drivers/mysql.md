# MySQL driver

Contract: `packages/contracts/driver.ts`. Code: `native/database-drivers/mysql`.

## Supported

- Protocol 4.1 handshake, `utf8mb4`
- `caching_sha2_password` (fast and full paths) and `mysql_native_password`, including auth switch
- TLS modes: disabled, preferred, required, verify
- Text protocol queries, multiple result sets, streamed rows with backpressure
- Payloads over 16 MiB in both directions; incoming packet limit 64 MiB
- Transactions, cancellation (`KILL QUERY`), connect timeout
- Metadata on a separate session so browsing works during long queries
- `BIGINT` and `DECIMAL` are returned as strings to keep precision; dates are strings

## Not yet supported

- Prepared statements and the binary protocol
- Several statements in one request, or `DELIMITER`
- `LOAD DATA LOCAL INFILE` (deliberately refused)
- Compression, Unix sockets, named pipes, client certificates
- MariaDB `ed25519` authentication
- SSH tunnelling
- A custom CA can be passed to the driver but has no field in the UI

## Behaviour to know about

- Rows beyond `maxRows` (1000 in the UI) are read and discarded; use Cancel or `LIMIT` for huge tables.
- Cancel uses a second login. If a statement finishes as Cancel is pressed, `KILL QUERY` can reach
  the next statement on that session.

## Tested against

The integration suite has been run against the `mysql:latest` Docker image (server 26.10.0).
CI is set up to add 8.0 and 8.4; MariaDB is untested.

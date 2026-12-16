# API Studio

Switch with **Data | API** in the header. Requests and responses are cards in the same stream as queries.

- **Composer:** method, URL, headers (one `Name: value` per line, `#` disables), body (JSON, text,
  urlencoded form), bearer or basic auth, redirect and TLS options. Enter in the URL or Ctrl+Enter sends.
- **Environments:** named sets of variables used as `{{name}}` in the URL, headers, body and auth.
  A variable marked secret is kept in the OS credential store and is never sent back to the UI.
  Renaming a secret variable requires typing its value again.
- **Saved requests:** listed in the Atlas, grouped by an optional collection name.
- **History:** the last 200 requests as written, with variables unfilled.

The engine is described in [its README](../../native/protocol-engines/http/README.md).

## Still to do

API keys as an auth type, OAuth 2, JWT tools, global variables, nested folders, assertions, scripts,
chaining, response comparison, import/export (Postman, OpenAPI, HAR), code generation, WebSocket.

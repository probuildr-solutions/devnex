# API Studio

Switch with **Data | API** in the header. Requests and responses are cards in the same stream as queries.

- **Composer:** method, URL, headers (one `Name: value` per line, `#` disables), body (JSON, text,
  urlencoded form), bearer or basic auth, redirect and TLS options. Enter in the URL or Ctrl+Enter sends.
- **Environments:** named sets of variables used as `{{name}}` in the URL, headers, body and auth.
  A variable marked secret is kept in the OS credential store and is never sent back to the UI.
  Renaming a secret variable requires typing its value again.
- **Saved requests:** listed in the Atlas, grouped by an optional collection name.
- **History:** the last 200 requests as written, with variables unfilled.

## Checks

The **checks** tab takes one check per line, run on every response of that request and saved with it:

```
status == 200            status < 300
time < 500               (milliseconds)
header content-type contains json
header x-request-id exists
json $.items[0].id == 3  json $.total > 0   json $.error missing
body contains ok         body matches "id":\s*\d+
```

Operators: `==` `!=` `contains` `matches` (regular expression) `exists` `missing` `<` `>`. The card shows
`2/3 checks` and, for each failure, what was found. Lines that do not parse are listed under the box and
skipped. Values are literal: `{{variables}}` are not filled in checks.

## Copy as cURL

**cURL** in the composer or on a card copies the request as a `curl` command for a POSIX shell.
`{{variables}}` stay unfilled, so no secret from an environment is copied; anything typed literally
into a token or password field is.

## WebSocket

A `ws://` or `wss://` URL turns **Send** into **Connect**. The session is a card with the traffic in
order and a box to send text; it stays connected while you work elsewhere. Headers, auth, environments,
saved requests and history work as for HTTP. `{{variables}}` are filled in when connecting, not in the
messages you type.

A card shows the last 500 messages and the first 16 KiB of each. When a server sends faster than the
screen can take, the excess is counted rather than shown. At most 20 connections are open at once.

Engines: [HTTP](../../native/protocol-engines/http/README.md),
[WebSocket](../../native/protocol-engines/websocket/README.md).

## Still to do

API keys as an auth type, OAuth 2, JWT tools, global variables, nested folders, scripts, chaining,
response comparison, import/export (Postman, OpenAPI, HAR, cURL), more code generation targets, and
checks on WebSocket messages.

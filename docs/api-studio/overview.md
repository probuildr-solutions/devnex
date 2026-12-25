# API Studio

Switch with **Data | API** in the reactor. Requests and responses are cards in the same stream as queries.

- **Composer:** method, URL, headers (one `Name: value` per line, `#` disables), body (JSON, text,
  urlencoded form), bearer, basic or API key auth (sent as a header or a query parameter), redirect and TLS options. Enter in the URL or Ctrl+Enter sends.
- **Environments:** named sets of variables used as `{{name}}` in the URL, headers, body and auth.
  A variable marked secret is kept in the OS credential store and is never sent back to the UI.
  Renaming a secret variable requires typing its value again.
- **Saved requests:** listed in the Atlas, grouped by an optional collection name.
- **Environment:** chosen per request, in the composer or the reactor. A new request has none. A saved request
  keeps its choice, and brings it back when opened.
- **Calls belong to their request:** each saved request keeps its last 30 calls with their responses, and shows
  them again when you open it. **+ New request** starts an empty one; saving it keeps the calls already made. A
  request you leave without saving stays under **Not saved** until the app closes. Closing a card removes that
  call. There is no separate history.

## Global variables

**Globals** on the reactor, or **API: Global variables** in the command palette, holds variables that every
request can use, with or without an environment. An environment's variable of the same name wins. Globals
can be secret, and are stored like environment variables. Captures still save into the selected environment,
not into the globals.

## OAuth 2.0

Choose **OAuth 2.0** in the auth tab. DevNex gets the token when you send, and adds it as a bearer
`Authorization` header. A header of that name you set yourself wins.

- **Client credentials:** token URL, client ID, secret and scopes.
- **Sign in with browser:** authorization code with PKCE. DevNex asks before opening your browser and
  waits up to three minutes on `http://127.0.0.1:<port>/callback`, which must be registered with the
  provider. Leave the port at 0 if it accepts any loopback port. **Cancel** on the card stops waiting.
- Tokens are held in memory by the main process, never shown to the page or written to disk. They are
  renewed when they expire (with the refresh token if there is one) and dropped after a `401`. To sign
  in as someone else, restart DevNex or change the client ID or scopes.
- Every field takes `{{variables}}`; a typed-in client secret is blanked when saved. URLs need
  `https://` or `http://`.
- Not included: the implicit, password and device grants. **Copy as cURL** leaves the token out. A
  WebSocket connection waiting for a sign-in cannot be cancelled; it times out.

## Chaining requests

Under **Checks**, the second box saves values from a response as variables, one per line:

```
token = json $.access_token
id = header location
```

- They go into the selected environment, so the next request can use `{{token}}`.
- A new variable is **secret** (kept in the credential store, masked for AI). One that already exists
  keeps its setting and is overwritten.
- Nothing is saved from a response of 400 or above, or when a value is not found. The card shows
  **saved** counts, and its Checks view says why one was skipped.
- You send the requests yourself; there is no runner that plays a whole sequence.
- Captures are saved with the request and travel in exported collections. After importing one, check
  them: a capture can overwrite a variable such as your base URL.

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

## Import from cURL

Paste a `curl` command into the URL box (for example "Copy as cURL" from a browser's network tab). It
replaces the request being edited: method, URL, headers, body, bearer or basic credentials, `-L` and
`-k`. Options with no equivalent, such as `--max-time`, are listed after the import. Multipart forms
(`-F`), pipes, redirects and command substitution are refused; nothing in the pasted text is ever run.
Credentials in the pasted command land in the composer as typed, so saving the request blanks them as
usual.

## OpenAPI import

**Import…** also reads an OpenAPI 3 or Swagger 2 description, in **JSON only** (convert YAML first).

- One request per operation, grouped by its first tag.
- Path parameters and required query and header parameters become `{{variables}}`; optional ones are
  left out. JSON and form bodies are filled with the file's examples, or placeholders from the schema.
- Sign-in becomes `{{token}}`, `{{username}}`/`{{password}}`, `{{apiKey}}` or OAuth 2 with
  `{{clientId}}`/`{{clientSecret}}`. Set the ones you need in an environment.
- Only references inside the file are followed; nothing is fetched.
- The file decides where requests go. The import message lists the hosts: check them before sending,
  because your variables are filled into what you send there.

## Collections

**Import…** in the Atlas reads a Postman collection (version 2.0 or 2.1); **⭳** beside a collection
writes it out as 2.1. Folders become collections named `Collection / Folder`.

- Carried over: method, URL, enabled headers, raw and urlencoded bodies, bearer, basic and API key
  auth (including auth inherited from a folder), redirect and TLS settings, and DevNex's checks.
- Left out, and named after the import: scripts (never run), file and multipart bodies, other auth
  types and collection variables.
- Importing never replaces anything: a collection name already in use gets a number.
- Typed-in tokens, passwords, keys and sensitive headers are blanked, as when saving. Anything secret
  written into a URL or body is kept as it is, and is therefore in an export too.

## Running a collection

**▶** beside a collection in the Atlas sends its requests one after another, after asking. They go in name
order, so name them `1 sign in`, `2 list` and so on. Each uses its own saved environment, and values
captured from one response are there for the next. A request fails on an error, a status of 400 or more, a
failed check or a capture that found nothing; the run stops there and the rest are not sent. WebSocket
requests are skipped. The card lists each result and opens a request when clicked; each request keeps the
call made. Requests are sent as saved, so a secret typed directly into one was blanked: use a variable.

## Comparing responses

A response that has an earlier one in the same request offers **Changes**: the lines of the body added and
removed since the call before, and the status if it differs. JSON is laid out first. Headers are not
compared. A call read back from disk has its stored secrets masked, so those lines can show as changed.

## Tokens

A response holding JSON Web Tokens offers **JWT**: the header and claims of up to five, with the issued and
expiry times. It only decodes: the signature is not checked, so do not take the claims as proof of anything.

## HAR recordings

**Import…** also reads a HAR file, which a browser's developer tools save from the Network tab. Only calls
are kept: images, scripts, styles, fonts and preflights are left out, and a repeated call is imported once.
Requests are numbered in the order recorded, so **▶** replays them in that order. Cookies and multipart
bodies are left out and credential headers are blanked. A recording can hold secrets in URLs and bodies,
which are kept as they are: treat the file with care.

## Copy as code

**Code…** beside **cURL** copies the request being edited as JavaScript `fetch`, Python `requests` or
PowerShell. As with cURL, `{{variables}}` stay unfilled, anything typed literally is copied, and an OAuth 2
token is not included. Options a target cannot express are noted in a comment at the top.

## WebSocket

A `ws://` or `wss://` URL turns **Send** into **Connect**. The session is a card with the traffic in
order and a box to send text; it stays connected while you work elsewhere. Headers, auth, environments,
saved requests and their calls work as for HTTP. `{{variables}}` are filled in when connecting, not in the
messages you type.

A card shows the last 500 messages and the first 16 KiB of each. When a server sends faster than the
screen can take, the excess is counted rather than shown. At most 20 connections are open at once.

Engines: [HTTP](../../native/protocol-engines/http/README.md),
[WebSocket](../../native/protocol-engines/websocket/README.md).

## Still to do

Nested folders, scripts, YAML OpenAPI files, and
checks on WebSocket messages.

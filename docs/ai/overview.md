# AI assistance

## Setup

**✦ Ask AI** in the composer, or **AI: Provider settings** in the command palette.

| Provider | Address | Notes |
| --- | --- | --- |
| Claude (Anthropic) | `https://api.anthropic.com` | Default model `claude-opus-5-5` |
| OpenAI-compatible | `https://api.openai.com/v1`, or a local server such as `http://localhost:11434/v1` | Enter the model name |

One provider is configured at a time. The key is stored in the operating system's credential store and
never returned to the interface. Changing the provider type or address discards the key.
Plain `http` is accepted only for this computer.

## Asking

Write a query, explain it, optimise it, or (from **✦ Fix with AI** on a failed run) fix an error.
Answers are cards in the stream. **Load into editor** copies the first SQL block; nothing runs until you
press Run, and destructive statements are confirmed as usual.

## What is sent

The request is shown in full and leaves the computer only when you press **Send**. It can contain:

- your question
- the statement, if **Include the statement** is ticked
- the error message, when fixing
- table and column names, types and keys of the chosen database, if ticked (up to 60 tables, those
  named in your question first)

Table contents are never read for this. Statements and error messages can contain data values. String
literals are masked when the text mentions `PASSWORD` or `IDENTIFIED`; nothing else is masked.

## Debugging a WebSocket session

**✦ Debug with AI** on a socket card sends the URL (query values masked), headers, state, close code
and reason, protocol and message counts. The messages themselves, the last 40 at most and 1,000
characters each, go only if you tick the box. Masking is the same as for API calls, and message text is
masked by field name too.

## Follow-up questions

**↳ Follow up** on an answer asks about it. The provider keeps nothing between requests, so the earlier
request and answer are sent again with your question. The preview shows the new question first, then
everything repeated, and nothing is sent until you press **Send**. A follow-up can itself be followed up.

Conversations are kept in memory for the ten most recent answers, and are dropped when the provider
settings change or the app closes. A conversation over about 150,000 characters cannot be continued.

## Analysing a schema

**✦ Analyse** in the Atlas header (or "AI: Analyse schema…") reviews the selected database or schema:
indexes, keys and relationships, integrity risks and types. It sends table and column names, types,
indexes, constraints and the server's row and size estimates, never table contents. Up to 60 tables
(about 60,000 characters) are sent; the preview says how many were left out, and tables named in the
focus box go first.

Each suggested statement can be loaded into the editor. None runs until you run it. Without a query
workload or data, index advice is a hypothesis: check it against how the tables are really used.

## Debugging an API call

**✦ Debug with AI** on a response or failed request. It sends the method, URL as written (with
`{{variables}}` unfilled), header names and values, status, timing and any error. Bodies are included
only if you tick the box, cut to 8,000 characters each.

Before it is shown to you, the text is masked:

- headers, query parameters, and JSON or form fields with credential-like names (token, password,
  cookie, API key and similar); a value that is only a variable is kept
- every stored secret variable, plain, URL-encoded, JSON-escaped or base64
- bearer and basic values and JSON web tokens anywhere in the text

Masking works by name and pattern, so it can miss a secret in an unexpected place, such as a path
segment or an oddly named field. Read the preview.

## How it connects

DevNex calls the provider's HTTP API with its own HTTP engine; no vendor SDK is used. For the Claude
models that support it, a request declined by a safety check is retried on another model by the
provider (server-side fallback). Redirects are not followed.

## Not yet

Streaming answers, execution plans, SSH sessions and other parts of the app.

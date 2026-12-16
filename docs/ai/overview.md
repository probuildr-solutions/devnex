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

## How it connects

DevNex calls the provider's HTTP API with its own HTTP engine; no vendor SDK is used. For the Claude
models that support it, a request declined by a safety check is retried on another model by the
provider (server-side fallback). Redirects are not followed.

## Not yet

Streaming answers, follow-up questions, execution plans, schema analysis, and assistance outside the
database studio.

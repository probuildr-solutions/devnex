# Security

## In place

- Sandboxed renderer, context isolation, no Node integration, strict CSP
- Navigation, new windows and web permissions denied
- IPC accepts calls only from the app's own page; inputs are validated with strict schemas
- Passwords are kept out of profile files, history and renderer reads
- A saved password is dropped if a profile's host, port, user or TLS settings change
- Server data is bounds-checked in the native parser; `LOCAL INFILE` requests are refused
- RSA key retrieval over plaintext is opt-in
- API requests: header injection refused, response parsing bounds-checked, decompression capped,
  credentials not carried across origins on redirect, secret variables kept in the OS credential store
- SSH: host key verified before credentials are sent, changed keys refused, strict key exchange,
  authenticated encryption only; local file paths come only from native dialogs
- Import and export paths come only from native dialogs; imports and SQL files are confirmed first
- AI requests are shown in full before they are sent, contain no table contents, and use a key bound to one provider address
- API exchanges and WebSocket sessions sent for AI debugging are masked and previewed; contents are opt-in
- Tunnels listen on loopback only; a database password is dropped if its SSH route changes
- WebSocket: handshake verified, message size and send queue bounded, traffic to the UI batched and
  capped; messages are held in memory only
- Confirmation dialog for `DROP`, `TRUNCATE`, `ALTER ... DROP`, and `DELETE`/`UPDATE` without `WHERE`
  (a safety net, not an access control)

## Threats still open

| Threat | Note |
| --- | --- |
| Active network attacker | `preferred` and `required` TLS do not check certificates. Use `verify`. |
| Local malware as the same user | Can read the OS credential store. |
| Query history | SQL text is stored unencrypted, apart from statements mentioning passwords. |
| Secrets typed into an API request | Auth fields and credential-like headers are blanked before saving, but a secret written literally in a URL or body is stored in saved requests and their calls. Use a secret variable. |
| Kept responses | A saved request's calls are stored unencrypted in `calls/`, one file per request. Stored secret values, cookies and credential-like headers are masked; anything else a response contains, such as a token a server issued, is kept. |
| API responses | Held in memory only; anything the server returns is shown on screen. |
| First SSH connection | The fingerprint is only as good as the check the user makes. |
| SSH protocol code | Written in-house and not externally audited, though its cryptography is from `node:crypto`. |
| Exported and SQL files | Exports are stored unencrypted. A SQL file runs with the full rights of the connection. CSV opened in a spreadsheet can contain formulas taken from the data. |
| AI provider | What you send is subject to the provider’s terms. Table and column names can themselves be sensitive. Names or data in a database could try to steer the answer, so read SQL before running it. |
| Open tunnel | Any program or user on this computer can connect through a running tunnel or SOCKS proxy. |
| Tampered build | No code signing, notarisation or update channel yet. |

## Not yet done

Penetration test, DAST, coverage-guided fuzzing, sanitizer builds of the addon, SBOM.

## Runtime dependency added

`@xterm/xterm` and `@xterm/addon-fit` (MIT) draw the terminal. They see terminal output and keystrokes
and have no network access under the renderer's content security policy.

## Known dependency finding

`npm audit` (16 December 2026) reports high severity advisories for `tar` 7, used by `electron-builder` at
packaging time. It is not part of the shipped app. Upgrade `electron-builder` when it moves to tar 8.

## Voice commands

The microphone is used only while voice commands are on. Speech is recognized on this computer by Windows; audio is not stored or sent. Phrases reach the recognizer over stdin, never as script text, and voice cannot delete, confirm a question or approve a risky statement. See `docs/design/current.md`.

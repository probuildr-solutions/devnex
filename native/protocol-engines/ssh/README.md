# SSH and SFTP engine

Written for DevNex. All cryptography comes from `node:crypto`; no SSH library is used.

## Files

| File | Contents |
| --- | --- |
| `wire.ts`, `packets.ts` | Data types and the encrypted packet protocol |
| `transport.ts`, `hostkey.ts` | Version and key exchange, re-keying, host key verification |
| `client.ts` | Authentication and channels |
| `keys.ts` | Private key files |
| `sftp.ts` | SFTP version 3 |
| `forward.ts` | Local, remote and dynamic (SOCKS5) forwarding |

## Algorithms

| | |
| --- | --- |
| Key exchange | `curve25519-sha256`, `ecdh-sha2-nistp256`, with strict key exchange (Terrapin) |
| Host keys | `ssh-ed25519`, `ecdsa-sha2-nistp256`, `rsa-sha2-512/256` (2048 bits or more) |
| Ciphers | `aes256-gcm`, `aes128-gcm`, `aes256-ctr`, `aes128-ctr` |
| MACs | `hmac-sha2-256-etm`, `hmac-sha2-512-etm` |
| Sign-in | Password, keyboard-interactive password, public key |

There is no SHA-1, CBC or compression, so very old servers are refused.

## Behaviour

- The host key is checked before any credential is sent
- New keys every 1 GiB, or when the server asks
- Flow control: a shell's window reopens only after the terminal has drawn the data
- Forwarding listens on loopback only, at both ends; at most 128 connections per tunnel
- SOCKS5 supports CONNECT without authentication
- Downloads go to a `.devnex-part` file and are renamed when complete

## Not yet

Listening beyond loopback, forwarding Unix sockets, SCP, FTP, SSH agent, certificates, jump hosts, ChaCha20-Poly1305, and
passphrase-protected **OpenSSH-format** keys (they need bcrypt, which `node:crypto` lacks; PEM and
PKCS#8 keys with a passphrase work). Re-keying is by traffic only, not by time.

## Tests

`tests/unit/ssh.test.ts` needs nothing. `tests/integration/ssh.test.ts` runs against OpenSSH.

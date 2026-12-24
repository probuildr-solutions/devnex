# Servers (SSH, SFTP and tunnels)

Switch with the reactor (**Data**, **API**, **Files & Shell**) in the reactor.

- **Servers:** pills beside its slice in the reactor. Sign in with a password or a private key file; passwords and
  passphrases are kept in the OS credential store.
- **Trust:** the first connection shows the server's fingerprint for approval. A changed key is refused
  until you choose **Forget host key**.
- **Shell:** each session is a card in the stream with a full terminal (xterm.js draws it; the protocol
  is DevNex's own). Ctrl+Shift+C copies, Ctrl+Shift+V pastes, Ctrl+Shift+P opens the command palette.
- **Files:** the Atlas shows the active session's files: browse, upload, download, new folder, rename,
  permissions, delete. Folders cannot yet be transferred or deleted with contents.

## Tunnels

**⇄ Tunnels** beside its slice in the reactor holds saved tunnels; each running one is a card with its traffic.

| Type | Does |
| --- | --- |
| Local | A port on this computer reaches a host and port as the SSH server sees them |
| Remote | A port on the server reaches a host and port as this computer sees them |
| Dynamic | A SOCKS5 proxy on this computer whose connections leave from the server |

Each tunnel has its own SSH connection, so closing a shell does not stop it. Listeners are bound to
loopback. While a tunnel runs, other programs and users on this computer can use it.

A tunnel that drops is shown as closed; it is not restarted automatically.

## Databases through SSH

In a database connection choose **Connect through SSH**. Host and port are then as the SSH server sees
them. DevNex opens a private tunnel when you connect and closes it when you disconnect. Certificate
checks still use the database's own host name.

The engine is described in [its README](../../native/protocol-engines/ssh/README.md).

## Still to do

Automatic reconnection of tunnels, SCP, FTP and FTPS, session logs,
folder transfers, an in-app text editor for remote files.

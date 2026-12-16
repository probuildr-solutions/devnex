# Servers (SSH and SFTP)

Switch with **Data | API | Servers** in the header.

- **Servers:** pills in the header. Sign in with a password or a private key file; passwords and
  passphrases are kept in the OS credential store.
- **Trust:** the first connection shows the server's fingerprint for approval. A changed key is refused
  until you choose **Forget host key**.
- **Shell:** each session is a card in the stream with a full terminal (xterm.js draws it; the protocol
  is DevNex's own). Ctrl+Shift+C copies, Ctrl+Shift+V pastes, Ctrl+Shift+P opens the command palette.
- **Files:** the Atlas shows the active session's files: browse, upload, download, new folder, rename,
  permissions, delete. Folders cannot yet be transferred or deleted with contents.

The engine is described in [its README](../../native/protocol-engines/ssh/README.md).

## Still to do

Tunnels (local, remote, dynamic, and for database connections), SCP, FTP and FTPS, session logs,
folder transfers, an in-app text editor for remote files.

import type { DevNexApi } from '../../../../packages/contracts/ipc.ts'

import type { DataEvent } from '../../../../packages/contracts/data.ts'
import type { SshEvent } from '../../../../packages/contracts/ssh.ts'
import type { SocketEvent } from '../../../../packages/contracts/http.ts'

declare global {
  interface Window {
    devnex: DevNexApi & {
      onSocketEvents(listener: (events: SocketEvent[]) => void): () => void
      onSshEvents(listener: (events: SshEvent[]) => void): () => void
      onDataEvents(listener: (events: DataEvent[]) => void): () => void
    }
  }
}

export const api = window.devnex

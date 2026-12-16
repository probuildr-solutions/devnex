import type { DevNexApi } from '../../../../packages/contracts/ipc.ts'

import type { SocketEvent } from '../../../../packages/contracts/http.ts'

declare global {
  interface Window {
    devnex: DevNexApi & { onSocketEvents(listener: (events: SocketEvent[]) => void): () => void }
  }
}

export const api = window.devnex

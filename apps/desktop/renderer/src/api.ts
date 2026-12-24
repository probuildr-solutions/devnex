import type { DevNexApi } from '../../../../packages/contracts/ipc.ts'

import type { DataEvent } from '../../../../packages/contracts/data.ts'
import type { SshEvent } from '../../../../packages/contracts/ssh.ts'
import type { SocketEvent } from '../../../../packages/contracts/http.ts'

import type { VoiceEvent } from '../../../../packages/contracts/voice.ts'

declare global {
  interface Window {
    devnex: DevNexApi & {
      onSocketEvents(listener: (events: SocketEvent[]) => void): () => void
      onSshEvents(listener: (events: SshEvent[]) => void): () => void
      onDataEvents(listener: (events: DataEvent[]) => void): () => void
      onVoiceEvents(listener: (event: VoiceEvent) => void): () => void
    }
  }
}

export const api = window.devnex

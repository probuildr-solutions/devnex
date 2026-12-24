import { contextBridge, ipcRenderer } from 'electron'
import { VOICE_EVENTS } from '../../../packages/contracts/voice.ts'
import { CHANNELS, DATA_EVENTS, SOCKET_EVENTS, SSH_EVENTS, type Reply } from '../../../packages/contracts/ipc.ts'

// Only these named calls are exposed; the renderer never sees ipcRenderer.
const api = Object.fromEntries(
  CHANNELS.map((channel) => [
    channel,
    async (argument?: unknown) => {
      const reply: Reply<unknown> = await ipcRenderer.invoke(`devnex:${channel}`, argument)
      if (reply.ok) return reply.value
      throw new Error(reply.error.message)
    },
  ]),
)

// Subscriptions for pushed data; the Electron event object stays on this side.
const subscribe = (channel: string) => (listener: (events: unknown) => void) => {
  const forward = (_event: unknown, events: unknown) => listener(events)
  ipcRenderer.on(channel, forward)
  return () => void ipcRenderer.removeListener(channel, forward)
}
contextBridge.exposeInMainWorld('devnex', {
  ...api,
  onSocketEvents: subscribe(SOCKET_EVENTS),
  onSshEvents: subscribe(SSH_EVENTS),
  onDataEvents: subscribe(DATA_EVENTS),
  onVoiceEvents: subscribe(VOICE_EVENTS),
})

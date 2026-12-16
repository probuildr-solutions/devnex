import { contextBridge, ipcRenderer } from 'electron'
import { CHANNELS, SOCKET_EVENTS, type Reply } from '../../../packages/contracts/ipc.ts'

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

// One subscription for pushed data; the Electron event object stays on this side.
contextBridge.exposeInMainWorld('devnex', {
  ...api,
  onSocketEvents(listener: (events: unknown) => void) {
    const forward = (_event: unknown, events: unknown) => listener(events)
    ipcRenderer.on(SOCKET_EVENTS, forward)
    return () => void ipcRenderer.removeListener(SOCKET_EVENTS, forward)
  },
})

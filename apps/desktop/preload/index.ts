import { contextBridge, ipcRenderer } from 'electron'
import { CHANNELS, type Reply } from '../../../packages/contracts/ipc.ts'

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

contextBridge.exposeInMainWorld('devnex', api)

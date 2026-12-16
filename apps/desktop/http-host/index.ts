// Utility process for outgoing API requests and WebSocket sessions.
import { send, type HttpRequest } from '../../../native/protocol-engines/http/client.ts'

import { connectWebSocket, type Session, type SocketOptions } from '../../../native/protocol-engines/websocket/client.ts'
import { SocketFeed } from './socket-feed.ts'

const running = new Map<string, AbortController>()
const sockets = new Map<string, Session>()
const MAX_SOCKETS = 20
const feed = new SocketFeed((event) => process.parentPort.postMessage({ event }))

const methods: Record<string, (p: any) => Promise<unknown>> = {
  async send({ executionId, request }: { executionId: string; request: Omit<HttpRequest, 'body'> & { body?: string } }) {
    const controller = new AbortController()
    running.set(executionId, controller)
    try {
      const body = request.body === undefined ? undefined : Buffer.from(request.body, 'utf8')
      return await send({ ...request, body }, controller.signal)
    } finally {
      running.delete(executionId)
    }
  },
  async openSocket({ sessionId, options }: { sessionId: string; options: SocketOptions }) {
    if (sockets.size + running.size >= MAX_SOCKETS) throw new Error('Too many open connections; close one first')
    const controller = new AbortController()
    running.set(sessionId, controller)
    try {
      const session = await connectWebSocket(options, {
        message: (kind, data) => feed.message(sessionId, 'in', kind, data),
        close(code, reason) {
          sockets.delete(sessionId)
          feed.closed(sessionId, code, reason)
        },
      }, controller.signal)
      sockets.set(sessionId, session)
      return { protocol: session.protocol }
    } finally {
      running.delete(sessionId)
    }
  },
  async sendSocket({ sessionId, data }) {
    const session = sockets.get(sessionId)
    if (!session) throw new Error('The WebSocket is closed')
    session.send(data)
    feed.message(sessionId, 'out', 'text', Buffer.from(data, 'utf8'))
  },
  async closeSocket({ sessionId }) {
    running.get(sessionId)?.abort()
    sockets.get(sessionId)?.close()
  },
  async cancel({ executionId }) {
    running.get(executionId)?.abort()
  },
}

process.parentPort.on('message', async ({ data }) => {
  try {
    const value = await methods[data.method]!(data.params)
    process.parentPort.postMessage({ id: data.id, ok: true, value })
  } catch (error) {
    const e = error as Error & { code?: string }
    process.parentPort.postMessage({ id: data.id, ok: false, error: { message: e.message, code: e.code ?? 'ERROR' } })
  }
})

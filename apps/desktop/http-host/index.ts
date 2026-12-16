// Utility process for outgoing API requests.
import { send, type HttpRequest } from '../../../native/protocol-engines/http/client.ts'

const running = new Map<string, AbortController>()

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

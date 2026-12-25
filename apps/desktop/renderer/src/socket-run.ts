// A WebSocket session as a card in the stream, and how pushed events change it.
import type { RequestSpec, SocketEvent, SocketMessage } from '../../../../packages/contracts/http.ts'

export const KEPT_MESSAGES = 500

export interface SocketRun {
  kind: 'ws'
  id: string
  thread?: string
  request: RequestSpec
  environmentName?: string
  startedAt: number
  status: 'connecting' | 'open' | 'closed' | 'error'
  messages: SocketMessage[]
  /** Messages that are no longer shown. */
  lost: number
  protocol?: string
  closeCode?: number
  closeReason?: string
  error?: string
}

export const isLive = (run: { kind: string; status: string }) =>
  ((run.kind === 'job' || run.kind === 'ai' || run.kind === 'collection') && run.status === 'running') ||
  ((run.kind === 'ws' || run.kind === 'ssh' || run.kind === 'tunnel') && (run.status === 'connecting' || run.status === 'open'))

export function applySocketEvents<T extends { kind: string; id: string; status: string }>(
  runs: T[],
  events: SocketEvent[],
): (T | SocketRun)[] {
  return runs.map((run) => {
    if (run.kind !== 'ws') return run
    let next = run as unknown as SocketRun
    for (const event of events) {
      if (event.type === 'host-exit') {
        if (next.status === 'connecting' || next.status === 'open') next = { ...next, status: 'closed', closeCode: 1006, closeReason: 'The connection process stopped' }
      } else if (event.sessionId === next.id) {
        if (event.type === 'message') {
          const messages = [...next.messages, event.message]
          const excess = Math.max(0, messages.length - KEPT_MESSAGES)
          next = { ...next, messages: messages.slice(excess), lost: next.lost + excess }
        } else if (event.type === 'dropped') {
          next = { ...next, lost: next.lost + event.count }
        } else {
          next = { ...next, status: 'closed', closeCode: event.code, closeReason: event.reason }
        }
      }
    }
    return next
  })
}

/** Whether the URL opens a socket, looking through the environment's readable variables. */
export function isSocketUrl(url: string, variables: { name: string; value: string; secret: boolean }[] = []): boolean {
  const filled = url.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (all, name: string) =>
    variables.find((v) => v.name === name && !v.secret)?.value ?? all)
  return /^\s*wss?:\/\//i.test(filled)
}

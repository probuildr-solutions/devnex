// Batches socket traffic so a chatty server cannot flood the main process or the UI.
import type { SocketEvent, SocketMessage } from '../../../packages/contracts/http.ts'

const INTERVAL_MS = 80
export const MAX_BATCH = 200
export const SHOWN_BYTES = 16 * 1024

export class SocketFeed {
  private queue: SocketEvent[] = []
  private readonly dropped = new Map<string, number>()
  private timer?: NodeJS.Timeout

  constructor(private readonly post: (events: SocketEvent[]) => void) {}

  message(sessionId: string, direction: SocketMessage['direction'], kind: SocketMessage['kind'], data: Buffer): void {
    if (this.queue.length >= MAX_BATCH) {
      this.dropped.set(sessionId, (this.dropped.get(sessionId) ?? 0) + 1)
    } else {
      const shown = data.subarray(0, SHOWN_BYTES)
      const text = shown.toString(kind === 'text' ? 'utf8' : 'hex')
      this.queue.push({ type: 'message', sessionId, message: { direction, kind, text, bytes: data.length, at: Date.now() } })
    }
    this.schedule()
  }

  closed(sessionId: string, code: number, reason: string): void {
    this.queue.push({ type: 'closed', sessionId, code, reason })
    this.schedule()
  }

  private schedule(): void {
    this.timer ??= setTimeout(() => this.flush(), INTERVAL_MS)
  }

  flush(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    const events = this.queue
    this.queue = []
    for (const [sessionId, count] of this.dropped) events.push({ type: 'dropped', sessionId, count })
    this.dropped.clear()
    if (events.length) this.post(events)
  }
}

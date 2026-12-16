import { utilityProcess, type UtilityProcess } from 'electron'

interface Pending {
  resolve(value: unknown): void
  reject(error: Error): void
}

export class HostClient {
  private child?: UtilityProcess
  private nextId = 0
  private readonly pending = new Map<number, Pending>()

  constructor(
    private readonly script: string,
    private readonly nativePath: string,
    private readonly serviceName: string,
    /** Messages the host sends on its own, and notice that it ended. */
    private readonly onEvent?: (event: unknown) => void,
  ) {}

  call<T>(method: string, params: unknown): Promise<T> {
    const child = this.child ?? this.start()
    const id = ++this.nextId
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
      child.postMessage({ id, method, params })
    })
  }

  private start(): UtilityProcess {
    const child = utilityProcess.fork(this.script, [], {
      serviceName: this.serviceName,
      env: { ...process.env, DEVNEX_NATIVE_PATH: this.nativePath },
    })
    child.on('message', (reply) => {
      if (reply.event) return this.onEvent?.(reply.event)
      const waiting = this.pending.get(reply.id)
      this.pending.delete(reply.id)
      if (reply.ok) waiting?.resolve(reply.value)
      else waiting?.reject(Object.assign(new Error(reply.error.message), { code: reply.error.code }))
    })
    child.on('exit', (code) => {
      this.child = undefined
      const error = Object.assign(new Error(`${this.serviceName} stopped (exit ${code}). Try again.`), {
        code: 'HOST_EXIT',
      })
      for (const waiting of this.pending.values()) waiting.reject(error)
      this.pending.clear()
      this.onEvent?.([{ type: 'host-exit' }])
    })
    this.child = child
    return child
  }

  stop(): void {
    this.child?.kill()
  }
}

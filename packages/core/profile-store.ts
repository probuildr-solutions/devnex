// Local metadata as JSON with atomic replace. Secrets never go in here.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export class JsonStore<T> {
  private value: T

  constructor(private readonly path: string, fallback: T) {
    try {
      this.value = JSON.parse(readFileSync(path, 'utf8')) as T
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        // Keep the unreadable file for recovery instead of overwriting it.
        renameSync(path, `${path}.corrupt-${Date.now()}`)
      }
      this.value = fallback
    }
  }

  get(): T {
    return this.value
  }

  set(value: T): void {
    mkdirSync(dirname(this.path), { recursive: true })
    const temp = `${this.path}.tmp`
    writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 })
    renameSync(temp, this.path)
    this.value = value
  }
}

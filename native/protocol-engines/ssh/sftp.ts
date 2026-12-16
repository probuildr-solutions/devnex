// SFTP version 3 (draft-ietf-secsh-filexfer-02), the version OpenSSH serves.
import { open, rename, rm, stat as localStat } from 'node:fs/promises'
import type { Channel } from './client.ts'
import * as w from './wire.ts'
import { Reader, SshError } from './wire.ts'

const FXP = {
  init: 1, version: 2, open: 3, close: 4, read: 5, write: 6, lstat: 7, setstat: 9, opendir: 11, readdir: 12,
  remove: 13, mkdir: 14, rmdir: 15, realpath: 16, stat: 17, rename: 18,
  status: 101, handle: 102, data: 103, name: 104, attrs: 105,
} as const

const EOF_STATUS = 1
const CHUNK = 32 * 1024
const PARALLEL = 32
const MAX_MESSAGE = 512 * 1024
const MAX_ENTRIES = 50_000

export interface Attributes {
  size: number
  mode: number
  modified: number
}

export interface Entry extends Attributes {
  name: string
  kind: 'directory' | 'file' | 'link' | 'other'
}

export type Progress = (done: number, total: number) => void

function attributes(reader: Reader): Attributes {
  const flags = reader.uint32()
  const out = { size: 0, mode: 0, modified: 0 }
  if (flags & 1) out.size = reader.uint64()
  if (flags & 2) reader.bytes(8)
  if (flags & 4) out.mode = reader.uint32()
  if (flags & 8) {
    reader.uint32()
    out.modified = reader.uint32() * 1000
  }
  if (flags & 0x80000000) {
    for (let count = reader.uint32(); count > 0; count--) {
      reader.string()
      reader.string()
    }
  }
  return out
}

const kindOf = (mode: number): Entry['kind'] => {
  const type = mode & 0o170000
  return type === 0o040000 ? 'directory' : type === 0o100000 ? 'file' : type === 0o120000 ? 'link' : 'other'
}

export class Sftp {
  private buffer: Buffer = Buffer.alloc(0)
  private nextId = 1
  private readonly waiting = new Map<number, { resolve(v: { type: number; reader: Reader }): void; reject(e: Error): void }>()
  private version?: () => void
  private failed?: Error

  private constructor(private readonly channel: Channel) {
    channel.onData = (data) => this.receive(data)
    channel.onClose = () => this.fail(new SshError('The SFTP session closed', 'CLOSED'))
  }

  static async start(channel: Channel): Promise<Sftp> {
    const sftp = new Sftp(channel)
    await new Promise<void>((resolve, reject) => {
      sftp.version = resolve
      sftp.waiting.set(0, { resolve: () => {}, reject })
      void channel.write(w.string(w.concat(w.byte(FXP.init), w.uint32(3)))).catch(reject)
    })
    sftp.waiting.delete(0)
    return sftp
  }

  private fail(error: Error): void {
    this.failed = error
    for (const request of this.waiting.values()) request.reject(error)
    this.waiting.clear()
  }

  private receive(data: Buffer): void {
    this.channel.consume(data.length)
    this.buffer = Buffer.concat([this.buffer, data])
    try {
      while (this.buffer.length >= 4) {
        const length = this.buffer.readUInt32BE()
        if (length < 1 || length > MAX_MESSAGE) throw new SshError('Invalid SFTP message length')
        if (this.buffer.length < 4 + length) return
        const reader = new Reader(this.buffer.subarray(4, 4 + length))
        this.buffer = this.buffer.subarray(4 + length)
        const type = reader.byte()
        if (type === FXP.version) {
          this.version?.()
          continue
        }
        const id = reader.uint32()
        const request = this.waiting.get(id)
        this.waiting.delete(id)
        request?.resolve({ type, reader })
      }
    } catch (error) {
      this.fail(error as Error)
      this.channel.close()
    }
  }

  private call(type: number, ...payload: Buffer[]): Promise<{ type: number; reader: Reader }> {
    if (this.failed) return Promise.reject(this.failed)
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      this.channel.write(w.string(w.concat(w.byte(type), w.uint32(id), ...payload))).catch(reject)
    })
  }

  private status(reader: Reader): SshError {
    const code = reader.uint32()
    const message = reader.left ? reader.text().slice(0, 300) : ''
    const fallback = ['OK', 'End of file', 'No such file', 'Permission denied', 'Failure'][code] ?? 'Failure'
    return new SshError(message || fallback, `SFTP_${code}`)
  }

  private async expect(wanted: number, type: number, ...payload: Buffer[]): Promise<Reader> {
    const reply = await this.call(type, ...payload)
    if (reply.type === wanted) return reply.reader
    if (reply.type === FXP.status) throw this.status(reply.reader)
    throw new SshError('Unexpected SFTP reply')
  }

  private async done(type: number, ...payload: Buffer[]): Promise<void> {
    const reader = await this.expect(FXP.status, type, ...payload)
    if (reader.uint32() !== 0) {
      const again = new Reader(reader.rest())
      const message = again.left ? again.text() : 'The operation failed'
      throw new SshError(message || 'The operation failed', 'SFTP')
    }
  }

  async realpath(path: string): Promise<string> {
    const reader = await this.expect(FXP.name, FXP.realpath, w.string(path))
    reader.uint32()
    return reader.text()
  }

  async stat(path: string): Promise<Attributes> {
    return attributes(await this.expect(FXP.attrs, FXP.stat, w.string(path)))
  }

  async list(path: string): Promise<Entry[]> {
    const handle = (await this.expect(FXP.handle, FXP.opendir, w.string(path))).string()
    const entries: Entry[] = []
    try {
      for (;;) {
        const reply = await this.call(FXP.readdir, w.string(handle))
        if (reply.type === FXP.status) {
          if (reply.reader.uint32() === EOF_STATUS) break
          throw new SshError('Could not read the directory', 'SFTP')
        }
        for (let count = reply.reader.uint32(); count > 0; count--) {
          const name = reply.reader.text()
          reply.reader.string()
          const found = attributes(reply.reader)
          if (name !== '.' && name !== '..') entries.push({ name, kind: kindOf(found.mode), ...found })
        }
        if (entries.length > MAX_ENTRIES) throw new SshError('The directory has too many entries to show', 'TOO_MANY')
      }
    } finally {
      await this.done(FXP.close, w.string(handle)).catch(() => {})
    }
    return entries
  }

  mkdir = (path: string) => this.done(FXP.mkdir, w.string(path), w.uint32(0))
  rmdir = (path: string) => this.done(FXP.rmdir, w.string(path))
  remove = (path: string) => this.done(FXP.remove, w.string(path))
  rename = (from: string, to: string) => this.done(FXP.rename, w.string(from), w.string(to))
  chmod = (path: string, mode: number) => this.done(FXP.setstat, w.string(path), w.uint32(4), w.uint32(mode))

  private async openFile(path: string, flags: number): Promise<Buffer> {
    return (await this.expect(FXP.handle, FXP.open, w.string(path), w.uint32(flags), w.uint32(0))).string()
  }

  /** Writes to a temporary file beside the destination and renames it when complete. */
  async download(remote: string, local: string, progress: Progress = () => {}, cancel?: AbortSignal): Promise<void> {
    const { size } = await this.stat(remote)
    const handle = await this.openFile(remote, 1)
    const partial = `${local}.devnex-part`
    const file = await open(partial, 'w')
    let complete = false
    try {
      let next = 0
      let end = Infinity
      let done = 0
      // Several reads in flight keep a high-latency link busy. A short read asks for the rest.
      const worker = async () => {
        while (next < end) {
          let offset = next
          next += CHUNK
          let wanted = CHUNK
          while (wanted > 0 && offset < end) {
            if (cancel?.aborted) throw new SshError('Transfer cancelled', 'CANCELLED')
            const reply = await this.call(FXP.read, w.string(handle), w.uint64(offset), w.uint32(wanted))
            if (reply.type === FXP.status) {
              const error = this.status(reply.reader)
              if (error.code !== `SFTP_${EOF_STATUS}`) throw error
              end = Math.min(end, offset)
              break
            }
            const data = reply.reader.string()
            if (!data.length || data.length > wanted) throw new SshError('Invalid read reply')
            await file.write(data, 0, data.length, offset)
            offset += data.length
            wanted -= data.length
            done += data.length
            progress(done, Math.max(size, done))
          }
        }
      }
      await Promise.all(Array.from({ length: PARALLEL }, worker))
      complete = true
    } finally {
      await file.close()
      await this.done(FXP.close, w.string(handle)).catch(() => {})
      if (!complete) await rm(partial, { force: true })
    }
    await rename(partial, local)
  }

  async upload(local: string, remote: string, progress: Progress = () => {}, cancel?: AbortSignal): Promise<void> {
    const { size } = await localStat(local)
    const file = await open(local, 'r')
    try {
      // write | create | truncate
      const handle = await this.openFile(remote, 2 | 8 | 16)
      try {
        let next = 0
        let done = 0
        let stop = false
        const worker = async () => {
          const buffer = Buffer.alloc(CHUNK)
          while (!stop && next < size) {
            if (cancel?.aborted) throw new SshError('Transfer cancelled', 'CANCELLED')
            const offset = next
            next += CHUNK
            const { bytesRead } = await file.read(buffer, 0, CHUNK, offset)
            if (!bytesRead) break
            await this.done(FXP.write, w.string(handle), w.uint64(offset), w.string(Buffer.from(buffer.subarray(0, bytesRead))))
            done += bytesRead
            progress(done, size)
          }
        }
        await Promise.all(Array.from({ length: PARALLEL }, () => worker().catch((e) => ((stop = true), Promise.reject(e)))))
      } finally {
        await this.done(FXP.close, w.string(handle)).catch(() => {})
      }
    } finally {
      await file.close()
    }
  }
}

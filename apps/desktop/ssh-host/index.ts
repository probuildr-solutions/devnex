// Utility process for SSH sessions: shells and SFTP transfers.
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { HostKeyError, SshClient, type Channel, type SshOptions } from '../../../native/protocol-engines/ssh/client.ts'
import { startForward, type Forward, type ForwardSpec } from '../../../native/protocol-engines/ssh/forward.ts'
import { loadIdentity } from '../../../native/protocol-engines/ssh/keys.ts'
import { Sftp } from '../../../native/protocol-engines/ssh/sftp.ts'
import type { SshEvent, Transfer } from '../../../packages/contracts/ssh.ts'

const MAX_SESSIONS = 20
const MAX_KEY_FILE = 64 * 1024

interface Session {
  client: SshClient
  shell: Channel
  sftp?: Promise<Sftp>
  output: Buffer[]
  timer?: NodeJS.Timeout
}

const sessions = new Map<string, Session>()
const connecting = new Map<string, AbortController>()
const transfers = new Map<string, AbortController>()
const post = (events: SshEvent[]) => process.parentPort.postMessage({ event: events })

function session(id: string): Session {
  const found = sessions.get(id)
  if (!found) throw new Error('The session is closed')
  return found
}

/** Each tunnel has its own connection, so closing shells never drops it. */
const forwards = new Map<string, { client: SshClient; forward: Forward; timer: NodeJS.Timeout }>()
const MAX_FORWARDS = 32

function closeForward(forwardId: string, reason: string): void {
  connecting.get(forwardId)?.abort()
  const found = forwards.get(forwardId)
  if (!found) return
  forwards.delete(forwardId)
  clearInterval(found.timer)
  found.forward.close()
  found.client.close()
  post([{ type: 'tunnel-closed', forwardId, reason }])
}

/** SFTP runs on its own channel of the same connection, opened on first use. */
function sftp(id: string): Promise<Sftp> {
  const s = session(id)
  return (s.sftp ??= s.client.subsystem('sftp').then((c) => Sftp.start(c)).catch((error) => {
    s.sftp = undefined
    throw error
  }))
}

function flush(sessionId: string, s: Session): void {
  clearTimeout(s.timer)
  s.timer = undefined
  if (s.output.length) post([{ type: 'data', sessionId, data: Buffer.concat(s.output.splice(0)) }])
}

type ConnectOptions = Omit<SshOptions, 'identity'> & { keyPath?: string; passphrase?: string }

async function signIn({ keyPath, passphrase, ...options }: ConnectOptions, signal: AbortSignal) {
  let identity
  if (keyPath) {
    const file = await readFile(keyPath)
    if (file.length > MAX_KEY_FILE) throw new Error('That file is too large to be a private key')
    identity = loadIdentity(file, passphrase)
  }
  return SshClient.connect({ ...options, identity }, signal)
}

async function open(sessionId: string, options: ConnectOptions, cols: number, rows: number) {
  if (sessions.size + connecting.size >= MAX_SESSIONS) throw new Error('Too many open sessions; close one first')
  const controller = new AbortController()
  connecting.set(sessionId, controller)
  try {
    const client = await signIn(options, controller.signal)
    try {
      const shell = await client.shell(cols, rows)
      const s: Session = { client, shell, output: [] }
      sessions.set(sessionId, s)
      // Output is acknowledged by the terminal, so a flood stops at the channel window.
      shell.onData = (data) => {
        s.output.push(data)
        s.timer ??= setTimeout(() => flush(sessionId, s), 16)
      }
      let reason = ''
      client.onClose = (error) => (reason ||= error.message)
      shell.onClose = () => {
        flush(sessionId, s)
        if (!sessions.delete(sessionId)) return
        client.close()
        // The connection's own error, if any, is reported after this callback.
        setImmediate(() =>
          post([{ type: 'closed', sessionId, reason: shell.exitStatus !== undefined ? `Exit status ${shell.exitStatus}` : reason || 'Disconnected' }]))
      }
    } catch (error) {
      client.close()
      throw error
    }
  } finally {
    connecting.delete(sessionId)
  }
}

function startTransfer(sessionId: string, direction: Transfer['direction'], name: string, run: (s: Sftp, progress: (done: number, total: number) => void, signal: AbortSignal) => Promise<void>) {
  const controller = new AbortController()
  const transfer: Transfer = { id: randomUUID(), sessionId, name, direction, done: 0, total: 0, state: 'running' }
  transfers.set(transfer.id, controller)
  const report = () => post([{ type: 'transfer', transfer: { ...transfer } }])
  let reported = 0
  report()
  void sftp(sessionId)
    .then((s) =>
      run(s, (done, total) => {
        Object.assign(transfer, { done, total })
        if (Date.now() - reported < 150) return
        reported = Date.now()
        report()
      }, controller.signal))
    .then(
      () => (transfer.state = 'done'),
      (error: Error) => {
        transfer.state = controller.signal.aborted ? 'cancelled' : 'error'
        transfer.error = error.message
      },
    )
    .finally(() => {
      transfers.delete(transfer.id)
      report()
    })
}

const methods: Record<string, (p: any) => Promise<unknown>> = {
  async open({ sessionId, options, cols, rows }) {
    try {
      await open(sessionId, options, cols, rows)
      return {}
    } catch (error) {
      // A value rather than an error, so the fingerprint reaches the main process.
      if (error instanceof HostKeyError) return { hostKey: error.hostKey, code: error.code }
      throw error
    }
  },
  async forward({ forwardId, options, spec }: { forwardId: string; options: ConnectOptions; spec: ForwardSpec }) {
    if (forwards.size >= MAX_FORWARDS) throw new Error('Too many open tunnels; stop one first')
    const controller = new AbortController()
    connecting.set(forwardId, controller)
    let client: SshClient | undefined
    try {
      client = await signIn(options, controller.signal)
      const forward = await startForward(client, spec)
      let last = ''
      const timer = setInterval(() => {
        const now = JSON.stringify(forward.stats)
        if (now === last) return
        last = now
        post([{ type: 'tunnel', forwardId, ...forward.stats }])
      }, 500)
      forwards.set(forwardId, { client, forward, timer })
      client.onClose = (error) => closeForward(forwardId, error.message)
      return { port: forward.port }
    } catch (error) {
      client?.close()
      if (error instanceof HostKeyError) return { hostKey: error.hostKey, code: error.code }
      throw error
    } finally {
      connecting.delete(forwardId)
    }
  },
  async closeForward({ forwardId }) {
    closeForward(forwardId, 'Stopped')
  },
  async send({ sessionId, data }) {
    await session(sessionId).shell.write(Buffer.from(data, 'utf8'))
  },
  async resize({ sessionId, cols, rows }) {
    const s = sessions.get(sessionId)
    if (s) SshClient.resize(s.shell, cols, rows)
  },
  async ack({ sessionId, bytes }) {
    sessions.get(sessionId)?.shell.consume(bytes)
  },
  async close({ sessionId }) {
    connecting.get(sessionId)?.abort()
    sessions.get(sessionId)?.client.close()
  },
  async list({ sessionId, path }) {
    const s = await sftp(sessionId)
    const resolved = await s.realpath(path)
    return { path: resolved, entries: await s.list(resolved) }
  },
  async exists({ sessionId, path }) {
    return (await sftp(sessionId)).stat(path).then(() => true, () => false)
  },
  async mkdir({ sessionId, path }) {
    await (await sftp(sessionId)).mkdir(path)
  },
  async remove({ sessionId, path, directory }) {
    const s = await sftp(sessionId)
    await (directory ? s.rmdir(path) : s.remove(path))
  },
  async rename({ sessionId, from, to }) {
    await (await sftp(sessionId)).rename(from, to)
  },
  async chmod({ sessionId, path, mode }) {
    await (await sftp(sessionId)).chmod(path, mode)
  },
  async download({ sessionId, path, local }) {
    session(sessionId)
    startTransfer(sessionId, 'download', path.split('/').pop()!, (s, progress, signal) => s.download(path, local, progress, signal))
  },
  async upload({ sessionId, local, path }) {
    session(sessionId)
    startTransfer(sessionId, 'upload', basename(local), (s, progress, signal) => s.upload(local, path, progress, signal))
  },
  async cancel({ transferId }) {
    transfers.get(transferId)?.abort()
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

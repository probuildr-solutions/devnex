// SSH services: saved servers, host key trust, secrets and local file choices.
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { z } from 'zod'
import type { DevNexApi } from '../../../packages/contracts/ipc.ts'
import {
  ChmodInput, PathInput, RemoveInput, RenameInput, ServerInput, ShellAck, ShellData, ShellInput, ShellSize,
  StartTunnelInput, TunnelInput,
  type Listing, type Server, type Tunnel,
} from '../../../packages/contracts/ssh.ts'
import type { JsonStore } from '../../../packages/core/profile-store.ts'
import type { Vault } from '../../../packages/core/vault.ts'
import type { ForwardSpec } from '../../../native/protocol-engines/ssh/forward.ts'
import type { KnownHostKey } from '../../../native/protocol-engines/ssh/transport.ts'

export interface SshDeps {
  servers: JsonStore<Server[]>
  tunnels: JsonStore<Tunnel[]>
  knownHosts: JsonStore<Record<string, KnownHostKey>>
  vault: Vault
  ssh: { call<T>(method: string, params: unknown): Promise<T> }
  dialogs: {
    confirm(message: string, detail: string, action: string): Promise<boolean>
    pickKeyFile(): Promise<string | null>
    pickUploads(): Promise<string[]>
    pickDestination(name: string): Promise<string | null>
  }
}

type SshMethods = Pick<DevNexApi,
  'listServers' | 'saveServer' | 'deleteServer' | 'forgetHostKey' | 'chooseKeyFile' |
  'openShell' | 'sendShell' | 'resizeShell' | 'ackShell' | 'closeShell' |
  'listDirectory' | 'makeDirectory' | 'removeRemote' | 'renameRemote' | 'chmodRemote' |
  'downloadFile' | 'uploadFiles' | 'cancelTransfer' |
  'listTunnels' | 'saveTunnel' | 'deleteTunnel' | 'startTunnel' | 'stopTunnel'>

const Id = z.uuid()
const secretKey = (id: string) => `ssh:${id}`
const address = (s: { host: string; port: number }) => `${s.host.toLowerCase()}:${s.port}`
/** A server-chosen name must not steer where the save dialog starts. */
export const safeName = (path: string) =>
  (path.split('/').pop() ?? '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+$/, '_') || 'download'

export function createSshServices({ servers, tunnels, knownHosts, vault, ssh, dialogs }: SshDeps) {
  const server = (id: string): Server => {
    const found = servers.get().find((s) => s.id === id)
    if (!found) throw new Error('Unknown server')
    return found
  }

  /** Asks the host to connect, taking the user through trusting a new server first. */
  async function reach<T>(serverId: string, method: 'open' | 'forward', params: object): Promise<T> {
    const s = server(serverId)
    const secret = s.hasSecret ? (vault.get(secretKey(s.id)) ?? undefined) : undefined
    if (s.auth === 'password' && secret === undefined) throw new Error('Save a password for this server first')
    const connect = () =>
      ssh.call<{ hostKey?: KnownHostKey; code?: string }>(method, {
        ...params,
        options: {
          host: s.host, port: s.port, username: s.username, knownHostKey: knownHosts.get()[address(s)],
          ...(s.auth === 'key' ? { keyPath: s.keyPath, passphrase: secret } : { password: secret }),
        },
      })
    let result = await connect()
    if (result.code === 'UNKNOWN_HOST_KEY' && result.hostKey) {
      const trusted = await dialogs.confirm(
        `Trust ${s.host}?`,
        `This is the first connection. The server's ${result.hostKey.algorithm} key fingerprint is:\n\n${result.hostKey.fingerprint}\n\nCheck it with the server's owner before trusting it.`,
        'Trust and connect',
      )
      if (!trusted) throw new Error('The server was not trusted')
      knownHosts.set({ ...knownHosts.get(), [address(s)]: result.hostKey })
      result = await connect()
    }
    if (result.code === 'HOST_KEY_MISMATCH') {
      throw new Error(
        `The host key of ${s.host} changed to ${result.hostKey!.fingerprint}. Someone may be intercepting the connection. If the server was rebuilt, use Forget host key and connect again.`,
      )
    }
    if (result.code) throw new Error('The host key could not be verified')
    return result as T
  }

  const forwarder = {
    open: (serverId: string, forwardId: string, spec: ForwardSpec) =>
      reach<{ port: number }>(serverId, 'forward', { forwardId, spec }),
    async close(forwardId: string) {
      await ssh.call('closeForward', { forwardId })
    },
  }

  const methods: SshMethods = {
    async listTunnels() {
      return tunnels.get()
    },
    async saveTunnel(input) {
      const { id: given, ...fields } = TunnelInput.parse(input)
      server(fields.serverId)
      if (given && !tunnels.get().some((t) => t.id === given)) throw new Error('Unknown tunnel')
      const saved = { ...fields, id: given ?? randomUUID() } as Tunnel
      tunnels.set([...tunnels.get().filter((t) => t.id !== saved.id), saved])
      return saved
    },
    async deleteTunnel(raw) {
      const id = Id.parse(raw)
      tunnels.set(tunnels.get().filter((t) => t.id !== id))
    },
    async startTunnel(input) {
      const { runId, tunnelId } = StartTunnelInput.parse(input)
      const tunnel = tunnels.get().find((t) => t.id === tunnelId)
      if (!tunnel) throw new Error('Unknown tunnel')
      const { id: _, name: __, serverId, ...spec } = tunnel
      const { port } = await forwarder.open(serverId, runId, spec)
      return { port }
    },
    async stopTunnel(raw) {
      await forwarder.close(Id.parse(raw))
    },
    async listServers() {
      return servers.get()
    },
    async saveServer(input) {
      const { id: given, secret, ...fields } = ServerInput.parse(input)
      const existing = given ? server(given) : undefined
      const id = existing?.id ?? randomUUID()
      if (fields.auth === 'key' && !fields.keyPath) throw new Error('Choose a private key file')
      // A stored secret must not follow the profile to a different target.
      const moved = existing && (['host', 'port', 'username', 'auth', 'keyPath'] as const).some((k) => existing[k] !== fields[k])
      let hasSecret = existing?.hasSecret ?? false
      if (secret) vault.set(secretKey(id), secret)
      else if (secret === '' || moved) vault.delete(secretKey(id))
      if (secret !== undefined) hasSecret = secret !== ''
      else if (moved) hasSecret = false
      const saved: Server = { ...fields, keyPath: fields.auth === 'key' ? fields.keyPath : undefined, id, hasSecret }
      servers.set(existing ? servers.get().map((s) => (s.id === id ? saved : s)) : [...servers.get(), saved])
      return saved
    },
    async deleteServer(raw) {
      const { id } = server(Id.parse(raw))
      vault.delete(secretKey(id))
      servers.set(servers.get().filter((s) => s.id !== id))
      tunnels.set(tunnels.get().filter((t) => t.serverId !== id))
    },
    async forgetHostKey(raw) {
      const { [address(server(Id.parse(raw)))]: _removed, ...rest } = knownHosts.get()
      knownHosts.set(rest)
    },
    chooseKeyFile: () => dialogs.pickKeyFile(),

    async openShell(input) {
      const { sessionId, serverId, cols, rows } = ShellInput.parse(input)
      await reach(serverId, 'open', { sessionId, cols, rows })
    },
    async sendShell(input) {
      await ssh.call('send', ShellData.parse(input))
    },
    async resizeShell(input) {
      await ssh.call('resize', ShellSize.parse(input))
    },
    async ackShell(input) {
      await ssh.call('ack', ShellAck.parse(input))
    },
    async closeShell(id) {
      await ssh.call('close', { sessionId: Id.parse(id) })
    },

    async listDirectory(input) {
      return ssh.call<Listing>('list', PathInput.parse(input))
    },
    async makeDirectory(input) {
      await ssh.call('mkdir', PathInput.parse(input))
    },
    async removeRemote(input) {
      await ssh.call('remove', RemoveInput.parse(input))
    },
    async renameRemote(input) {
      await ssh.call('rename', RenameInput.parse(input))
    },
    async chmodRemote(input) {
      await ssh.call('chmod', ChmodInput.parse(input))
    },
    async downloadFile(input) {
      const { sessionId, path } = PathInput.parse(input)
      const local = await dialogs.pickDestination(safeName(path))
      if (local) await ssh.call('download', { sessionId, path, local })
    },
    async uploadFiles(input) {
      const { sessionId, path: directory } = PathInput.parse(input)
      const files = (await dialogs.pickUploads()).map((local) => ({
        local,
        path: `${directory.replace(/\/$/, '')}/${basename(local)}`,
      }))
      const existing: string[] = []
      for (const file of files) {
        if (await ssh.call<boolean>('exists', { sessionId, path: file.path })) existing.push(basename(file.local))
      }
      if (existing.length && !(await dialogs.confirm('Replace files on the server?', existing.join('\n'), 'Replace'))) return
      for (const file of files) await ssh.call('upload', { sessionId, ...file })
    },
    async cancelTransfer(id) {
      await ssh.call('cancel', { transferId: Id.parse(id) })
    },
  }
  return { ...methods, forwarder }
}

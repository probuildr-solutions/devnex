// SSH and SFTP contracts. Renderer input is validated with these schemas in the main process.
import { z } from 'zod'

const Id = z.uuid()
const RemotePath = z.string().min(1).max(4096).refine((p) => !p.includes('\0'), 'Invalid path')
const Size = z.number().int().min(1).max(1000)

export const ServerInput = z.strictObject({
  id: Id.optional(),
  name: z.string().trim().min(1).max(64),
  host: z.string().trim().min(1).max(255).regex(/^[^\s/]+$/, 'Host must not contain spaces or slashes'),
  port: z.number().int().min(1).max(65535),
  username: z.string().trim().min(1).max(128),
  auth: z.enum(['password', 'key']),
  keyPath: z.string().max(1024).optional(),
  /** Password, or key passphrase. Omitted keeps the stored one; empty removes it. */
  secret: z.string().max(4096).optional(),
})
export type ServerInput = z.input<typeof ServerInput>
export type Server = Omit<z.output<typeof ServerInput>, 'secret' | 'id'> & {
  id: string
  hasSecret: boolean
}

export const ShellInput = z.strictObject({ sessionId: Id, serverId: Id, cols: Size, rows: Size })
export const ShellData = z.strictObject({ sessionId: Id, data: z.string().max(1_000_000) })
export const ShellSize = z.strictObject({ sessionId: Id, cols: Size, rows: Size })
export const ShellAck = z.strictObject({ sessionId: Id, bytes: z.number().int().min(1).max(10_000_000) })
export const PathInput = z.strictObject({ sessionId: Id, path: RemotePath })
export const RemoveInput = z.strictObject({ sessionId: Id, path: RemotePath, directory: z.boolean() })
export const RenameInput = z.strictObject({ sessionId: Id, from: RemotePath, to: RemotePath })
export const ChmodInput = z.strictObject({ sessionId: Id, path: RemotePath, mode: z.number().int().min(0).max(0o7777) })

const Port = z.number().int().min(1).max(65535)
const TargetHost = z.string().trim().min(1).max(255).regex(/^[^\s/]+$/, 'Host must not contain spaces or slashes')
const tunnelBase = {
  id: Id.optional(),
  name: z.string().trim().min(1).max(64),
  serverId: Id,
  /** 0 picks any free port. */
  listenPort: z.number().int().min(0).max(65535),
}
export const TunnelInput = z.discriminatedUnion('kind', [
  z.strictObject({ ...tunnelBase, kind: z.literal('local'), targetHost: TargetHost, targetPort: Port }),
  z.strictObject({ ...tunnelBase, kind: z.literal('remote'), targetHost: TargetHost, targetPort: Port }),
  z.strictObject({ ...tunnelBase, kind: z.literal('dynamic') }),
])
export type TunnelInput = z.input<typeof TunnelInput>
export type Tunnel = TunnelInput & { id: string }
export const StartTunnelInput = z.strictObject({ runId: Id, tunnelId: Id })
export type StartTunnelInput = z.input<typeof StartTunnelInput>

export type ShellInput = z.input<typeof ShellInput>
export type ShellData = z.input<typeof ShellData>
export type ShellSize = z.input<typeof ShellSize>
export type ShellAck = z.input<typeof ShellAck>
export type PathInput = z.input<typeof PathInput>
export type RemoveInput = z.input<typeof RemoveInput>
export type RenameInput = z.input<typeof RenameInput>
export type ChmodInput = z.input<typeof ChmodInput>

export interface RemoteEntry {
  name: string
  kind: 'directory' | 'file' | 'link' | 'other'
  size: number
  mode: number
  modified: number
}

export interface Listing {
  path: string
  entries: RemoteEntry[]
}

export interface Transfer {
  id: string
  sessionId: string
  name: string
  direction: 'upload' | 'download'
  done: number
  total: number
  state: 'running' | 'done' | 'error' | 'cancelled'
  error?: string
}

export type SshEvent =
  | { type: 'data'; sessionId: string; data: Uint8Array }
  | { type: 'closed'; sessionId: string; reason: string }
  | { type: 'transfer'; transfer: Transfer }
  | { type: 'tunnel'; forwardId: string; connections: number; received: number; sent: number }
  | { type: 'tunnel-closed'; forwardId: string; reason: string }
  | { type: 'host-exit' }

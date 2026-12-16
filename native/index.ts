import { createRequire } from 'node:module'
import { join } from 'node:path'

export const ColumnKind = { String: 0, Number: 1, Binary: 2 } as const

export interface Packet {
  seq: number
  payload: Buffer
}

export interface PgMessage {
  type: string
  payload: Buffer
}

export interface ParsedResponse {
  status: number
  statusText: string
  httpVersion: string
  headers: [string, string][]
  body: Buffer
  truncated: boolean
}

export type Cell = string | number | Buffer | null

export interface NativeAddon {
  PacketFramer: new (maxPacketBytes?: number) => { push(chunk: Buffer): Packet[]; reset(): void }
  decodeTextRow(payload: Buffer, kinds: Uint8Array): Cell[]
  PgFramer: new (maxMessageBytes?: number) => { push(chunk: Buffer): PgMessage[] }
  decodePgRow(payload: Buffer, kinds: Uint8Array): Cell[]
  HttpParser: new (headRequest: boolean, maxBodyBytes: number) => {
    push(chunk: Buffer): boolean
    finish(): void
    result(): ParsedResponse
  }
  WsParser: new (maxMessageBytes: number) => {
    push(chunk: Buffer): { opcode: number; data: Buffer }[]
  }
  // Present on Windows only.
  credentialWrite?(target: string, secret: Buffer): void
  credentialRead?(target: string): Buffer | null
  credentialDelete?(target: string): void
}

let cached: NativeAddon | undefined

export function loadNative(): NativeAddon {
  if (!cached) {
    // DEVNEX_NATIVE_PATH is set by the app; tests and scripts run from the repo root.
    const path = process.env.DEVNEX_NATIVE_PATH ?? join(process.cwd(), 'dist', 'native', 'devnex_native.node')
    cached = createRequire(path)(path) as NativeAddon
  }
  return cached
}

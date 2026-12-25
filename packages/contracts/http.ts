// API Studio contracts. Renderer input is validated with these schemas in the main process.
import { z } from 'zod'

const Id = z.uuid()
export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const

/** A check on the response. Evaluated where the response is shown; nothing here is sent. */
export const Assertion = z.strictObject({
  type: z.enum(['status', 'time', 'header', 'json', 'body']),
  /** Header name or JSON path; empty for the other types. */
  target: z.string().max(256),
  op: z.enum(['==', '!=', 'contains', 'matches', 'exists', 'missing', '<', '>']),
  value: z.string().max(4096),
})
export type Assertion = z.output<typeof Assertion>

export const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/

/** A value taken from a response and saved as a variable, for the next request to use. */
export const Capture = z.strictObject({
  name: z.string().regex(VARIABLE_NAME),
  from: z.enum(['json', 'header']),
  /** JSON path or header name. */
  target: z.string().min(1).max(256),
})
export type Capture = z.output<typeof Capture>

export const RequestSpec = z.strictObject({
  method: z.enum(METHODS),
  url: z.string().min(1).max(16_384),
  headers: z.array(z.tuple([z.string().max(256), z.string().max(32_768)])).max(100).default([]),
  body: z.string().max(5_000_000).default(''),
  bodyType: z.enum(['none', 'json', 'text', 'form']).default('none'),
  auth: z
    .discriminatedUnion('type', [
      z.strictObject({ type: z.literal('none') }),
      z.strictObject({ type: z.literal('bearer'), token: z.string().max(32_768) }),
      z.strictObject({ type: z.literal('basic'), username: z.string().max(1024), password: z.string().max(4096) }),
      z.strictObject({ type: z.literal('apikey'), name: z.string().min(1).max(256), value: z.string().max(32_768), in: z.enum(['header', 'query']) }),
      z.strictObject({
        type: z.literal('oauth2'),
        grant: z.enum(['client_credentials', 'authorization_code']),
        tokenUrl: z.string().max(4096),
        /** Used by the authorization code grant only. */
        authUrl: z.string().max(4096).default(''),
        clientId: z.string().max(1024),
        clientSecret: z.string().max(4096).default(''),
        scope: z.string().max(4096).default(''),
        /** Where the client's own credentials go on the token request. */
        clientAuth: z.enum(['header', 'body']).default('header'),
        /** 0 picks a free port; some providers insist on the one registered with them. */
        redirectPort: z.number().int().min(0).max(65535).default(0),
      }),
    ])
    .default({ type: 'none' }),
  followRedirects: z.boolean().default(true),
  verifyTls: z.boolean().default(true),
  assertions: z.array(Assertion).max(50).default([]),
  captures: z.array(Capture).max(20).default([]),
})
export type RequestSpec = z.output<typeof RequestSpec>

export const SendInput = z.strictObject({ executionId: Id, environmentId: Id.optional(), request: RequestSpec })
export type SendInput = z.input<typeof SendInput>

export const SocketOpenInput = z.strictObject({ sessionId: Id, environmentId: Id.optional(), request: RequestSpec })
export type SocketOpenInput = z.input<typeof SocketOpenInput>
export const SocketSendInput = z.strictObject({ sessionId: Id, data: z.string().max(1_000_000) })
export type SocketSendInput = z.input<typeof SocketSendInput>

export interface SocketMessage {
  direction: 'in' | 'out'
  kind: 'text' | 'binary'
  /** Binary data is shown as hex. Long messages are cut; `bytes` is the full size. */
  text: string
  bytes: number
  at: number
}

export type SocketEvent =
  | { type: 'message'; sessionId: string; message: SocketMessage }
  /** Messages discarded because they arrived faster than the UI can take them. */
  | { type: 'dropped'; sessionId: string; count: number }
  | { type: 'closed'; sessionId: string; code: number; reason: string }
  /** The host process ended, taking every session with it. */
  | { type: 'host-exit' }

export const SavedRequestInput = z.strictObject({
  id: Id.optional(),
  collection: z.string().trim().max(128).default(''),
  name: z.string().trim().min(1).max(128),
  request: RequestSpec,
  /** The environment this request is sent with, chosen by the user. */
  environmentId: Id.optional(),
})
export type SavedRequestInput = z.input<typeof SavedRequestInput>
export type SavedRequest = z.output<typeof SavedRequestInput> & { id: string }

/** Global variables are kept as an environment with this id, which is never one you select. */
export const GLOBALS_ID = '00000000-0000-4000-8000-000000000000'

export const EnvironmentInput = z.strictObject({
  id: Id.optional(),
  name: z.string().trim().min(1).max(64),
  variables: z
    .array(
      z.strictObject({
        name: z.string().regex(VARIABLE_NAME),
        /** A secret sent empty keeps its stored value. */
        value: z.string().max(16_384),
        secret: z.boolean(),
      }),
    )
    .max(200),
})
export type EnvironmentInput = z.input<typeof EnvironmentInput>
/** Secret values are never returned to the renderer; theirs are empty strings. */
export type Environment = z.output<typeof EnvironmentInput> & { id: string }

export interface HttpResponseData {
  /** What the request's captures did; filled in by the main process. */
  captured?: { name: string; ok: boolean; detail?: string }[]
  status: number
  statusText: string
  httpVersion: string
  headers: [string, string][]
  /** Null when the body is binary or could not be decoded. */
  body: string | null
  bodyBytes: number
  truncated: boolean
  durationMs: number
  firstByteMs: number
  finalUrl: string
  redirects: number
  secure: boolean
}

/** A finished call, kept with the saved request it was made in. */
export const StoredCall = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('http'),
    id: Id,
    request: RequestSpec,
    environmentName: z.string().max(64).optional(),
    startedAt: z.number(),
    status: z.enum(['done', 'error']),
    error: z.string().max(4_096).optional(),
    /** How the checks came out on the response as it arrived, which is not what is kept of it. */
    checks: z.array(z.object({ ok: z.boolean(), label: z.string(), detail: z.string().optional() })).max(100).optional(),
    response: z.object({
      captured: z.array(z.object({ name: z.string(), ok: z.boolean(), detail: z.string().optional() })).optional(),
      status: z.number(),
      statusText: z.string(),
      httpVersion: z.string(),
      headers: z.array(z.tuple([z.string(), z.string()])).max(500),
      body: z.string().nullable(),
      bodyBytes: z.number(),
      truncated: z.boolean(),
      durationMs: z.number(),
      firstByteMs: z.number(),
      finalUrl: z.string(),
      redirects: z.number(),
      secure: z.boolean(),
    }).optional(),
  }),
  z.object({
    kind: z.literal('ws'),
    id: Id,
    request: RequestSpec,
    environmentName: z.string().max(64).optional(),
    startedAt: z.number(),
    status: z.enum(['closed', 'error']),
    messages: z.array(z.object({ direction: z.enum(['in', 'out']), kind: z.enum(['text', 'binary']), text: z.string(), bytes: z.number(), at: z.number() })).max(500),
    lost: z.number(),
    protocol: z.string().optional(),
    closeCode: z.number().optional(),
    closeReason: z.string().optional(),
    error: z.string().max(4_096).optional(),
  }),
])
export type StoredCall = z.output<typeof StoredCall>

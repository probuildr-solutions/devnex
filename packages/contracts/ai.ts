// AI assistance contracts. API keys go in; they never come back out.
import { z } from 'zod'
import { RequestSpec } from './http.ts'

const Id = z.uuid()
const Name = z.string().min(1).max(256)

export const AI_KINDS = {
  anthropic: { label: 'Claude (Anthropic)', baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-5' },
  openai: { label: 'OpenAI-compatible (including local models)', baseUrl: 'https://api.openai.com/v1', model: '' },
} as const

export const AiSettingsInput = z.strictObject({
  kind: z.enum(['anthropic', 'openai']),
  baseUrl: z.string().trim().min(1).max(500),
  model: z.string().trim().min(1, 'Enter a model name').max(200).regex(/^[^\s]+$/, 'A model name has no spaces'),
  /** Omitted keeps the stored key; an empty string removes it. */
  apiKey: z.string().max(1000).regex(/^[\x21-\x7e]*$/, 'The key contains spaces or unusual characters').optional(),
})
export type AiSettingsInput = z.input<typeof AiSettingsInput>
export interface AiSettings {
  kind: 'anthropic' | 'openai'
  baseUrl: string
  model: string
  hasKey: boolean
}

export const AI_TASKS = {
  write: 'Write a query',
  explain: 'Explain the query',
  optimize: 'Optimise the query',
  fix: 'Fix the error',
} as const

export const AiPrepareInput = z.strictObject({
  requestId: Id,
  task: z.enum(['write', 'explain', 'optimize', 'fix']),
  engine: z.enum(['mysql', 'postgresql']),
  question: z.string().max(4000),
  sql: z.string().max(20_000).optional(),
  error: z.string().max(4000).optional(),
  /** Where to read table structure from; omit to send none. */
  schema: z.strictObject({ connectionId: Id, database: Name }).optional(),
})
export type AiPrepareInput = z.input<typeof AiPrepareInput>

export const AiPrepareApiInput = z.strictObject({
  requestId: Id,
  question: z.string().max(4000),
  includeBodies: z.boolean(),
  request: RequestSpec,
  response: z
    .strictObject({
      status: z.number().int(),
      statusText: z.string().max(256),
      headers: z.array(z.tuple([z.string().max(1024), z.string().max(65_536)])).max(500),
      body: z.string().max(1_000_000).nullable(),
      truncated: z.boolean(),
      durationMs: z.number(),
      redirects: z.number().int(),
    })
    .optional(),
  error: z.string().max(4000).optional(),
})
export type AiPrepareApiInput = z.input<typeof AiPrepareApiInput>
/** The same, with defaults filled in. */
export type AiApiExchange = z.output<typeof AiPrepareApiInput>

export const AiPrepareSchemaInput = z.strictObject({
  requestId: Id,
  engine: z.enum(['mysql', 'postgresql']),
  schema: z.strictObject({ connectionId: Id, database: Name }),
  focus: z.string().max(4000),
})
export type AiPrepareSchemaInput = z.input<typeof AiPrepareSchemaInput>

export const AiPrepareFollowUpInput = z.strictObject({
  requestId: Id,
  /** The run whose answer this continues. */
  previousId: Id,
  question: z.string().trim().min(1).max(4000),
})
export type AiPrepareFollowUpInput = z.input<typeof AiPrepareFollowUpInput>

export const AiPrepareSocketInput = z.strictObject({
  requestId: Id,
  question: z.string().max(4000),
  includeMessages: z.boolean(),
  request: RequestSpec,
  status: z.enum(['connecting', 'open', 'closed', 'error']),
  protocol: z.string().max(256).optional(),
  closeCode: z.number().int().optional(),
  closeReason: z.string().max(1024).optional(),
  error: z.string().max(4000).optional(),
  messages: z
    .array(z.strictObject({ direction: z.enum(['in', 'out']), kind: z.enum(['text', 'binary']), text: z.string().max(70_000), bytes: z.number(), at: z.number() }))
    .max(500),
  lost: z.number().int().min(0),
})
export type AiPrepareSocketInput = z.input<typeof AiPrepareSocketInput>
export type AiSocketSession = Omit<z.output<typeof AiPrepareSocketInput>, 'requestId'>

/** Exactly what will leave the computer if the user sends it. */
export interface AiPreview {
  destination: string
  model: string
  system: string
  message: string
  tables: number
  omittedTables: number
}

export interface AiAnswer {
  text: string
  /** The SQL blocks of the answer, in order. */
  statements: string[]
  truncated: boolean
}

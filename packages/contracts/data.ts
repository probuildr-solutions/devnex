// Import and export contracts. File paths are never part of them: the main process asks for those.
import { z } from 'zod'

const Id = z.uuid()
const Name = z.string().min(1).max(256)

export const ExportInput = z.strictObject({
  jobId: Id,
  connectionId: Id,
  database: Name.optional(),
  source: z.union([z.strictObject({ table: Name }), z.strictObject({ sql: z.string().min(1).max(1_000_000) })]),
})
export const ImportInput = z.strictObject({
  jobId: Id,
  connectionId: Id,
  database: Name,
  table: Name,
  onError: z.enum(['rollback', 'skip']),
})
export const ScriptInput = z.strictObject({
  jobId: Id,
  connectionId: Id,
  database: Name.optional(),
  onError: z.enum(['stop', 'skip']),
})
export type ExportInput = z.input<typeof ExportInput>
export type ImportInput = z.input<typeof ImportInput>
export type ScriptInput = z.input<typeof ScriptInput>

export interface Job {
  id: string
  kind: 'export' | 'import' | 'script'
  file: string
  state: 'running' | 'done' | 'error' | 'cancelled'
  /** Rows written or imported, or statements run. */
  count: number
  skipped: number
  /** Progress through the input file; zero total when it cannot be known. */
  done: number
  total: number
  error?: string
  /** The first few problems that were skipped. */
  problems: string[]
}

export type DataEvent = { type: 'job'; job: Job } | { type: 'host-exit' }

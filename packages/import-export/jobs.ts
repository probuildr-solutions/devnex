// Streaming import and export. Each job has its own database session, so the app stays usable.
import { createReadStream } from 'node:fs'
import { open, rename, rm, stat, statfs } from 'node:fs/promises'
import { dirname, extname } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { Cell, ColumnInfo } from '../contracts/driver.ts'
import type { Job } from '../contracts/data.ts'
import { csvReader, detectDelimiter, FormatError, jsonReader, sqlReader, type CsvRow } from './readers.ts'
import { csvWriter, jsonWriter, quoteName, sqlLiteral, sqlWriter, type Engine } from './writers.ts'

export type SessionEvent =
  | { type: 'columns'; columns: { name: string }[] }
  | { type: 'row'; row: Cell[] }
  | { type: 'end' }

export interface Session {
  stream(sql: string): AsyncIterable<SessionEvent>
  cancel(): Promise<void>
}

export interface JobContext {
  engine: Engine
  session: Session
  job: Job
  signal: AbortSignal
  report(): void
}

const BATCH_ROWS = 500
const BATCH_CHARS = 1024 * 1024
const MAX_PROBLEMS = 20
const MIN_FREE_BYTES = 200 * 1024 * 1024

export class Cancelled extends Error {
  constructor() {
    super('Cancelled')
  }
}

const stopIfCancelled = (signal: AbortSignal) => {
  if (signal.aborted) throw new Cancelled()
}

async function execute(session: Session, sql: string): Promise<void> {
  for await (const _ of session.stream(sql));
}

/** Best effort: the connection may be the thing that failed. */
const rollback = (session: Session) => execute(session, 'ROLLBACK').catch(() => {})

/** Statements that only read. A read-only transaction is the second line of defence. */
export const isReadStatement = (sql: string) => {
  const [first] = sqlReader('postgresql').push(`${sql};          `)
  return /^(\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*\(*\s*(select|with|show|table|values)\b/i.test(first ?? '')
}

export async function exportRows(
  { engine, session, job, signal, report }: JobContext,
  source: { sql: string } | { table: string; namespace: string },
  path: string,
): Promise<void> {
  const sql = 'sql' in source
    ? source.sql
    : `SELECT * FROM ${quoteName(engine, source.namespace)}.${quoteName(engine, source.table)}`
  if (!isReadStatement(sql)) throw new FormatError('Only a query that reads data can be exported')
  const format = extname(path).slice(1).toLowerCase()
  const writer =
    format === 'json' ? jsonWriter()
    : format === 'sql' ? sqlWriter(engine, 'table' in source ? source.table : 'exported_rows')
    : csvWriter()

  const partial = `${path}.devnex-part`
  const file = await open(partial, 'w')
  let complete = false
  try {
    let pending = ''
    const flush = async () => {
      await file.write(pending)
      pending = ''
      // Stop well before the disk is full.
      const space = await statfs(dirname(path)).catch(() => undefined)
      if (space && space.bavail * space.bsize < MIN_FREE_BYTES) throw new Error('The disk is nearly full')
      report()
    }
    await execute(session, engine === 'mysql' ? 'START TRANSACTION READ ONLY' : 'BEGIN READ ONLY')
    let started = false
    for await (const event of session.stream(sql)) {
      stopIfCancelled(signal)
      if (event.type === 'columns') {
        if (started) throw new FormatError('The statement returns more than one result')
        started = true
        pending += writer.start(event.columns.map((c) => c.name))
      } else if (event.type === 'row') {
        pending += writer.row(event.row)
        job.count++
        if (pending.length >= BATCH_CHARS) await flush()
      }
    }
    if (!started) throw new FormatError('The statement returns no columns')
    pending += writer.end()
    await flush()
    complete = true
  } finally {
    await rollback(session)
    await file.close()
    if (!complete) await rm(partial, { force: true })
  }
  await rename(partial, path)
}

/** Decoded text of a file, chunk by chunk, keeping the progress figure current. */
async function* chunks(path: string, job: Job, signal: AbortSignal) {
  job.total = (await stat(path)).size
  const decoder = new StringDecoder('utf8')
  for await (const chunk of createReadStream(path, { highWaterMark: 256 * 1024 })) {
    stopIfCancelled(signal)
    job.done += (chunk as Buffer).length
    yield decoder.write(chunk as Buffer)
  }
}

function problem(job: Job, message: string): void {
  job.skipped++
  if (job.problems.length < MAX_PROBLEMS) job.problems.push(message.slice(0, 300))
}

type Value = Cell | boolean

/** Matches the file's column names to the table's, and converts values the text form cannot express. */
function mapper(names: string[], columns: ColumnInfo[]) {
  const targets = names.map((name) => {
    const found = columns.find((c) => c.name === name) ?? columns.find((c) => c.name.toLowerCase() === name.toLowerCase())
    if (!found) throw new FormatError(`The table has no column "${name}"`)
    return found
  })
  if (new Set(targets).size !== targets.length) throw new FormatError('Two columns in the file map to the same table column')
  const binary = targets.map((c) => /blob|binary|bytea|bit\b/i.test(c.type))
  return {
    names: targets.map((c) => c.name),
    value: (value: unknown, i: number): Value => {
      if (value === undefined || value === null) return null
      if (typeof value === 'object') return JSON.stringify(value)
      if (binary[i] && typeof value === 'string' && /^0x([0-9a-f]{2})*$/i.test(value)) return Buffer.from(value.slice(2), 'hex')
      return value as string | number | boolean
    },
  }
}

export async function importRows(
  context: JobContext,
  target: { namespace: string; table: string; columns: ColumnInfo[] },
  path: string,
  onError: 'rollback' | 'skip',
): Promise<void> {
  try {
    await insertRows(context, target, path, onError)
  } catch (error) {
    if (onError === 'rollback') await rollback(context.session)
    throw error
  }
}

async function insertRows(
  { engine, session, job, signal, report }: JobContext,
  target: { namespace: string; table: string; columns: ColumnInfo[] },
  path: string,
  onError: 'rollback' | 'skip',
): Promise<void> {
  if (!target.columns.length) throw new FormatError('The table was not found')
  const json = /\.(json|ndjson|jsonl)$/i.test(path)
  const table = `${quoteName(engine, target.namespace)}.${quoteName(engine, target.table)}`
  let batch: { tuple: string; line: number }[] = []
  let head = ''
  let size = 0
  let line = 0

  const flush = async () => {
    if (!batch.length) return
    stopIfCancelled(signal)
    const rows = batch
    batch = []
    size = 0
    try {
      await execute(session, `${head} ${rows.map((r) => r.tuple).join(',')}`)
      job.count += rows.length
    } catch (error) {
      if (onError === 'rollback') {
        throw new Error(`Rows ${rows[0]!.line}–${rows.at(-1)!.line}: ${(error as Error).message}`)
      }
      // Find the bad rows without losing the good ones beside them.
      for (const row of rows) {
        stopIfCancelled(signal)
        try {
          await execute(session, `${head} ${row.tuple}`)
          job.count++
        } catch (one) {
          problem(job, `Row ${row.line}: ${(one as Error).message}`)
        }
      }
    }
    report()
  }

  let map: ReturnType<typeof mapper> | undefined
  let signature = ''
  const add = async (names: string[], values: unknown[]) => {
    // JSON objects may list different keys; each shape gets its own statement.
    const shape = JSON.stringify(names)
    if (shape !== signature) {
      await flush()
      signature = shape
      map = mapper(names, target.columns)
      head = `INSERT INTO ${table} (${map.names.map((n) => quoteName(engine, n)).join(', ')}) VALUES`
    }
    const tuple = `(${values.map((v, i) => sqlLiteral(engine, map!.value(v, i))).join(', ')})`
    batch.push({ tuple, line })
    size += tuple.length
    if (batch.length >= BATCH_ROWS || size >= BATCH_CHARS) await flush()
  }

  if (onError === 'rollback') await execute(session, engine === 'mysql' ? 'START TRANSACTION' : 'BEGIN')
  if (json) {
    const reader = jsonReader()
    for await (const text of chunks(path, job, signal)) {
      for (const object of reader.push(text)) {
        line++
        await add(Object.keys(object), Object.values(object))
      }
    }
    reader.finish()
  } else {
    let reader: ReturnType<typeof csvReader> | undefined
    let header: string[] | undefined
    let start = ''
    const take = async (rows: CsvRow[]) => {
      for (const row of rows) {
        if (!header) {
          header = row.map((h) => h ?? '')
          mapper(header, target.columns)
          continue
        }
        line++
        if (row.length === header.length) await add(header, row)
        else if (onError === 'skip') problem(job, `Row ${line}: ${row.length} fields, expected ${header.length}`)
        else throw new Error(`Row ${line} has ${row.length} fields; the header has ${header.length}`)
      }
    }
    for await (const text of chunks(path, job, signal)) {
      if (!reader) {
        start += text
        if (!start.includes('\n') && job.done < job.total) continue
        reader = csvReader(detectDelimiter(start))
        await take(reader.push(start))
      } else await take(reader.push(text))
    }
    if (reader) await take(reader.finish())
  }
  await flush()
  if (onError === 'rollback') await execute(session, 'COMMIT')
}

export async function runScript(
  { engine, session, job, signal, report }: JobContext,
  path: string,
  onError: 'stop' | 'skip',
): Promise<void> {
  const reader = sqlReader(engine)
  let reported = 0
  const run = async (statements: string[]) => {
    for (const statement of statements) {
      stopIfCancelled(signal)
      try {
        await execute(session, statement)
        job.count++
      } catch (error) {
        const message = `Statement ${job.count + job.skipped + 1}: ${(error as Error).message}`
        if (onError === 'stop') throw new Error(message)
        problem(job, message)
      }
      if (Date.now() - reported > 200) {
        reported = Date.now()
        report()
      }
    }
  }
  for await (const text of chunks(path, job, signal)) await run(reader.push(text))
  await run(reader.finish())
  // MySQL reports an interrupted SLEEP as success, so the last statement needs its own check.
  stopIfCancelled(signal)
}

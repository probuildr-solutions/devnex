// Turning rows into CSV, JSON and SQL text.
import type { Cell } from '../contracts/driver.ts'

export type Engine = 'mysql' | 'postgresql'

export const quoteName = (engine: Engine, name: string) =>
  engine === 'mysql' ? `\`${name.replaceAll('`', '``')}\`` : `"${name.replaceAll('"', '""')}"`

const hex = (value: Uint8Array) => Buffer.from(value).toString('hex')

/** A literal that means the same whatever escaping mode the server that later reads it uses. */
export function sqlLiteral(engine: Engine, value: Cell | boolean): string {
  if (value === null) return 'NULL'
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : `'${value}'`
  if (value instanceof Uint8Array) return engine === 'mysql' ? `X'${hex(value)}'` : `decode('${hex(value)}', 'hex')`
  if (engine === 'mysql') {
    // A backslash is an escape in one sql_mode and a character in another; hex avoids the question.
    return /[\\\0\x1a]/.test(value)
      ? `CONVERT(X'${Buffer.from(value, 'utf8').toString('hex')}' USING utf8mb4)`
      : `'${value.replaceAll("'", "''")}'`
  }
  return value.includes('\\')
    ? `E'${value.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`
    : `'${value.replaceAll("'", "''")}'`
}

function csvField(value: Cell, delimiter = ','): string {
  if (value === null) return ''
  const text = value instanceof Uint8Array ? `0x${hex(value)}` : String(value)
  return text === '' || /["\r\n]/.test(text) || text.includes(delimiter) || /^\s|\s$/.test(text)
    ? `"${text.replaceAll('"', '""')}"`
    : text
}

export interface Writer {
  start(columns: string[]): string
  row(values: Cell[]): string
  end(): string
}

export const csvWriter = (): Writer => ({
  start: (columns) => `${columns.map((c) => csvField(c)).join(',')}\r\n`,
  row: (values) => `${values.map((v) => csvField(v)).join(',')}\r\n`,
  end: () => '',
})

export function jsonWriter(): Writer {
  let keys: string[] = []
  let count = 0
  return {
    start(columns) {
      // A query can return the same name twice; an object cannot.
      const seen = new Set<string>()
      keys = columns.map((name) => {
        let key = name
        for (let n = 2; seen.has(key); n++) key = `${name}_${n}`
        seen.add(key)
        return JSON.stringify(key)
      })
      return '['
    },
    row(values) {
      const fields = values.map((v, i) => `${keys[i]}:${JSON.stringify(v instanceof Uint8Array ? `0x${hex(v)}` : v)}`)
      return `${count++ ? ',' : ''}\n{${fields.join(',')}}`
    },
    end: () => '\n]\n',
  }
}

const BATCH_ROWS = 500
const BATCH_CHARS = 1024 * 1024

export function sqlWriter(engine: Engine, table: string): Writer {
  let head = ''
  let rows: string[] = []
  let size = 0
  const flush = () => {
    if (!rows.length) return ''
    const statement = `${head}\n${rows.join(',\n')};\n`
    rows = []
    size = 0
    return statement
  }
  return {
    start(columns) {
      head = `INSERT INTO ${quoteName(engine, table)} (${columns.map((c) => quoteName(engine, c)).join(', ')}) VALUES`
      return ''
    },
    row(values) {
      const tuple = `(${values.map((v) => sqlLiteral(engine, v)).join(', ')})`
      rows.push(tuple)
      size += tuple.length
      return rows.length >= BATCH_ROWS || size >= BATCH_CHARS ? flush() : ''
    },
    end: flush,
  }
}

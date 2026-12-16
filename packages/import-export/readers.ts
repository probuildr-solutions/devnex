// Incremental readers: each takes text in chunks of any size and yields complete records,
// so a file of any length is processed in bounded memory.

export class FormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FormatError'
  }
}

export const MAX_RECORD = 64 * 1024 * 1024

/** A field is null when it was empty and not quoted; `""` is an empty string. */
export type CsvRow = (string | null)[]

export function csvReader(delimiter: string) {
  let row: CsvRow = []
  let field = ''
  let quoted = false
  let inQuotes = false
  /** A quote was seen inside quotes: either the end or the first half of `""`. */
  let pending = false
  let started = false

  const endField = () => {
    row.push(!quoted && field === '' ? null : field)
    field = ''
    quoted = false
  }
  const endRow = (out: CsvRow[]) => {
    endField()
    // Blank lines carry nothing.
    if (row.length > 1 || row[0] !== null) out.push(row)
    row = []
  }

  return {
    push(chunk: string): CsvRow[] {
      const out: CsvRow[] = []
      let i = 0
      if (!started && chunk) {
        started = true
        if (chunk.charCodeAt(0) === 0xfeff) i = 1
      }
      for (; i < chunk.length; i++) {
        const c = chunk[i]!
        if (pending) {
          pending = false
          if (c === '"') {
            field += '"'
            continue
          }
          inQuotes = false
        }
        if (inQuotes) {
          if (c === '"') pending = true
          else field += c
        } else if (c === '"' && field === '' && !quoted) {
          quoted = inQuotes = true
        } else if (c === delimiter) endField()
        else if (c === '\n') {
          if (field.endsWith('\r')) field = field.slice(0, -1)
          endRow(out)
        } else if (!(c === '\r' && quoted)) field += c
      }
      if (field.length > MAX_RECORD) throw new FormatError('A CSV field is too large; check for an unclosed quote')
      return out
    },
    finish(): CsvRow[] {
      const out: CsvRow[] = []
      if (inQuotes && !pending) throw new FormatError('The CSV file ends inside a quoted field')
      if (field.endsWith('\r')) field = field.slice(0, -1)
      if (field !== '' || quoted || row.length) endRow(out)
      return out
    },
  }
}

export function detectDelimiter(header: string): string {
  const line = header.split('\n', 1)[0]!.replace(/"[^"]*"/g, '')
  const count = (d: string) => line.split(d).length
  return [',', ';', '\t'].reduce((best, d) => (count(d) > count(best) ? d : best))
}

/** Objects from a JSON array or from newline-delimited JSON. */
export function jsonReader() {
  let text = ''
  let depth = 0
  let inString = false
  let escaped = false
  let number = ''
  let first = true

  // Numbers too long for a double are kept as text, so large ids are not rounded.
  const flushNumber = () => {
    text += number.replace(/[eE.+-]/g, '').length > 15 ? `"${number}"` : number
    number = ''
  }

  const parse = (): Record<string, unknown> => {
    try {
      return JSON.parse(text) as Record<string, unknown>
    } catch {
      throw new FormatError(`Invalid JSON near: ${text.slice(0, 80)}`)
    } finally {
      text = ''
    }
  }

  return {
    push(chunk: string): Record<string, unknown>[] {
      const out: Record<string, unknown>[] = []
      if (first && chunk) {
        first = false
        if (chunk.charCodeAt(0) === 0xfeff) chunk = chunk.slice(1)
      }
      for (const c of chunk) {
        if (depth === 0) {
          if (c === '{') {
            depth = 1
            text = c
          } else if (!/[\s,[\]]/.test(c)) throw new FormatError('Expected an array of objects, or one object per line')
          continue
        }
        if (inString) {
          text += c
          if (escaped) escaped = false
          else if (c === '\\') escaped = true
          else if (c === '"') inString = false
          continue
        }
        if (/[0-9]/.test(c) || (number ? /[eE.+-]/.test(c) : c === '-')) {
          number += c
          continue
        }
        if (number) flushNumber()
        text += c
        if (c === '"') inString = true
        else if (c === '{' || c === '[') depth++
        else if (c === '}' || c === ']') {
          if (--depth === 0) out.push(parse())
        }
      }
      if (text.length > MAX_RECORD) throw new FormatError('A JSON object is too large')
      return out
    },
    finish(): Record<string, unknown>[] {
      if (depth) throw new FormatError('The JSON file ends inside an object')
      return []
    },
  }
}

/**
 * Splits a SQL script into statements, respecting quotes, comments, PostgreSQL dollar quoting and
 * the MySQL client's DELIMITER command.
 */
export function sqlReader(engine: 'mysql' | 'postgresql') {
  const mysql = engine === 'mysql'
  let buffer = ''
  /** How far into the buffer has been scanned. */
  let at = 0
  let delimiter = ';'
  /** Whether anything other than comments and space has been seen in this statement. */
  let code = false
  let first = true

  const cut = (end: number, skip: number, out: string[]) => {
    if (code) {
      const statement = buffer.slice(0, end).trim()
      if (mysql || !/^(\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*COPY\b[\s\S]*\bFROM\s+STDIN\b/i.test(statement)) out.push(statement)
      else throw new FormatError('COPY ... FROM STDIN is not supported. Export with pg_dump --inserts')
    }
    buffer = buffer.slice(end + skip)
    at = 0
    code = false
  }

  /** Index just past the closing mark, or -1 when more input is needed. */
  const closing = (mark: string, from: number, backslash: boolean): number => {
    for (let i = from; i < buffer.length; i++) {
      if (backslash && buffer[i] === '\\') i++
      else if (buffer.startsWith(mark, i)) return i + mark.length
    }
    return -1
  }

  function scan(final: boolean): string[] {
    const out: string[] = []
    while (at < buffer.length) {
      const c = buffer[at]!
      const rest = buffer.length - at
      // Line commands are only recognised between statements.
      if (!code && (mysql ? /^delimiter$/i.test(buffer.slice(at, at + 9)) : c === '\\')) {
        const end = buffer.indexOf('\n', at)
        if (end < 0 && !final) break
        const line = buffer.slice(at, end < 0 ? buffer.length : end).trim()
        if (mysql) {
          const next = line.split(/\s+/)[1]
          if (!next) throw new FormatError('DELIMITER needs a value')
          delimiter = next
        } else if (!/^\\(un)?restrict\b/.test(line)) {
          throw new FormatError(`psql commands are not supported: ${line.slice(0, 60)}`)
        }
        cut(end < 0 ? buffer.length : end, 1, out)
        continue
      }
      // Wait for more input before judging a token that may be cut in half.
      if (!final && rest < Math.max(delimiter.length, 9) && !/[\s;]/.test(c)) break
      if (buffer.startsWith(delimiter, at)) {
        cut(at, delimiter.length, out)
        continue
      }
      let end: number | undefined
      if (c === "'" || c === '"' || c === '`') {
        const escapes = c !== '`' && (mysql || (c === "'" && /(^|[^A-Za-z0-9_])[eE]$/.test(buffer.slice(Math.max(0, at - 2), at))))
        code = true
        end = closing(c, at + 1, escapes)
      } else if (buffer.startsWith('--', at) || (mysql && c === '#')) {
        end = closing('\n', at + 1, false)
        if (end < 0 && final) end = buffer.length
      } else if (buffer.startsWith('/*', at)) {
        // MySQL runs /*! ... */ comments, which dumps rely on.
        if (mysql && buffer[at + 2] === '!') code = true
        end = closing('*/', at + 2, false)
      } else if (!mysql && c === '$') {
        const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(buffer.slice(at, at + 80))?.[0]
        if (tag && !/[A-Za-z0-9_$]/.test(buffer[at - 1] ?? '')) {
          code = true
          end = closing(tag, at + tag.length, false)
        }
      }
      if (end === undefined) {
        if (!/\s/.test(c)) code = true
        at++
      } else if (end < 0) {
        if (final) throw new FormatError('The script ends inside a string or comment')
        break
      } else at = end
    }
    if (buffer.length > MAX_RECORD) throw new FormatError('A statement is larger than 64 MB')
    return out
  }

  return {
    push(chunk: string): string[] {
      if (first && chunk) {
        first = false
        if (chunk.charCodeAt(0) === 0xfeff) chunk = chunk.slice(1)
      }
      buffer += chunk
      return scan(false)
    },
    finish(): string[] {
      const out = scan(true)
      cut(buffer.length, 0, out)
      return out
    },
  }
}

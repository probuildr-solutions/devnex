/** Returns why a statement needs confirmation, or null. A safety net, not a security boundary. */
export function destructiveReason(sql: string, engine: 'mysql' | 'postgresql' = 'mysql'): string | null {
  // PostgreSQL strings do not treat backslash as an escape, and any "--" starts a comment.
  const postgres = engine === 'postgresql'
  const quoted = postgres
    ? /\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$|[eE]'(?:\\.|''|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"/g
    : /'(?:\\.|''|[^'\\])*'|"(?:\\.|""|[^"\\])*"|`(?:``|[^`])*`/g
  const code = sql
    .replace(quoted, "''")
    // /*! ... */ is executed by MySQL, so keep its contents.
    .replace(/\/\*!\d*([\s\S]*?)\*\//g, ' $1 ')
    .replace(postgres ? /\/\*[\s\S]*?\*\/|--[^\n]*/g : /\/\*[\s\S]*?\*\/|(?:--\s|#)[^\n]*/g, ' ')
    .trim()
    .toUpperCase()
  if (/^DROP\b/.test(code)) return 'DROP permanently removes a database object.'
  if (/^TRUNCATE\b/.test(code)) return 'TRUNCATE removes every row in the table.'
  if (/^ALTER\b[\s\S]*\bDROP\b/.test(code)) return 'ALTER ... DROP permanently removes part of a table.'
  if (/^DELETE\b/.test(code) && !/\bWHERE\b/.test(code)) return 'DELETE without WHERE removes every row.'
  if (/^UPDATE\b/.test(code) && !/\bWHERE\b/.test(code)) return 'UPDATE without WHERE changes every row.'
  if (/^WITH\b/.test(code) && /\b(DELETE\s+FROM|UPDATE\s+\S+\s+SET)\b/.test(code) && !/\bWHERE\b/.test(code)) {
    return 'This statement changes or removes rows without WHERE.'
  }
  return null
}

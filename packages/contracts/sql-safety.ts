/** Returns why a statement needs confirmation, or null. A safety net, not a security boundary. */
export function destructiveReason(sql: string): string | null {
  const code = sql
    .replace(/'(?:\\.|''|[^'\\])*'|"(?:\\.|""|[^"\\])*"|`(?:``|[^`])*`/g, "''")
    // /*! ... */ is executed by MySQL, so keep its contents.
    .replace(/\/\*!\d*([\s\S]*?)\*\//g, ' $1 ')
    .replace(/\/\*[\s\S]*?\*\/|(?:--\s|#)[^\n]*/g, ' ')
    .trim()
    .toUpperCase()
  if (/^DROP\b/.test(code)) return 'DROP permanently removes a database object.'
  if (/^TRUNCATE\b/.test(code)) return 'TRUNCATE removes every row in the table.'
  if (/^ALTER\b[\s\S]*\bDROP\b/.test(code)) return 'ALTER ... DROP permanently removes part of a table.'
  if (/^DELETE\b/.test(code) && !/\bWHERE\b/.test(code)) return 'DELETE without WHERE removes every row.'
  if (/^UPDATE\b/.test(code) && !/\bWHERE\b/.test(code)) return 'UPDATE without WHERE changes every row.'
  return null
}

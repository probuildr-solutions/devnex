// MySQL implementation of the relational DatabaseDriver contract.
import { randomUUID } from 'node:crypto'
import type {
  ColumnInfo, DatabaseDriver, QueryRequest, QueryResult, ResultSet, TableDetails, TableInfo,
} from '../../../packages/contracts/driver.ts'
import { MySqlConnection, type MySqlConfig } from './connection.ts'
import { MySqlError } from './protocol.ts'
import type { Cell } from '../../index.ts'

/** A string literal that needs no escaping, whatever the session sql_mode is. */
export function literal(value: string): string {
  return `CONVERT(X'${Buffer.from(value, 'utf8').toString('hex')}' USING utf8mb4)`
}

export function quoteIdentifier(value: string): string {
  return `\`${value.replaceAll('`', '``')}\``
}

export class MySqlDriver implements DatabaseDriver {
  readonly id = 'mysql'
  readonly name = 'MySQL'
  readonly version = '0.1.0'

  private config?: MySqlConfig
  private session?: MySqlConnection
  private metadata?: MySqlConnection
  private running?: string

  async connect(config: MySqlConfig): Promise<void> {
    await this.disconnect()
    this.session = await MySqlConnection.connect(config)
    this.config = config
  }

  async disconnect(): Promise<void> {
    const open = [this.session, this.metadata]
    this.session = this.metadata = this.config = undefined
    for (const connection of open) await connection?.close()
  }

  dispose(): Promise<void> {
    return this.disconnect()
  }

  private require(): MySqlConnection {
    if (!this.session) throw new MySqlError('Not connected', 'CLOSED')
    if (this.session.closed) throw new MySqlError('Connection lost. Reconnect to continue.', 'CONNECTION_LOST')
    return this.session
  }

  async testConnection(): Promise<{ ok: true; serverVersion: string; secure: boolean; latencyMs: number }> {
    const session = this.require()
    const started = performance.now()
    await session.ping()
    return { ok: true, serverVersion: session.serverVersion, secure: session.secure, latencyMs: performance.now() - started }
  }

  // Metadata uses its own session so browsing stays responsive during long queries.
  private async rows(sql: string): Promise<Cell[][]> {
    this.require()
    if (!this.metadata || this.metadata.closed) this.metadata = await MySqlConnection.connect(this.config!)
    const out: Cell[][] = []
    for await (const event of this.metadata.stream(sql)) if (event.type === 'row') out.push(event.row)
    return out
  }

  async getDatabases(): Promise<string[]> {
    const rows = await this.rows('SELECT SCHEMA_NAME FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME')
    return rows.map((r) => String(r[0]))
  }

  /** MySQL has no schema level below the database. */
  async getSchemas(database: string): Promise<string[]> {
    return [database]
  }

  async getTables(database: string): Promise<TableInfo[]> {
    const rows = await this.rows(
      `SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${literal(database)} ORDER BY TABLE_NAME`,
    )
    return rows.map((r) => ({ name: String(r[0]), type: String(r[1]).includes('VIEW') ? 'view' : 'table' }))
  }

  async getColumns(database: string, table: string): Promise<ColumnInfo[]> {
    const rows = await this.rows(
      'SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY FROM information_schema.COLUMNS ' +
        `WHERE TABLE_SCHEMA = ${literal(database)} AND TABLE_NAME = ${literal(table)} ORDER BY ORDINAL_POSITION`,
    )
    return rows.map((r) => ({ name: String(r[0]), type: String(r[1]), nullable: r[2] === 'YES', key: String(r[3]) }))
  }

  async describeTables(database: string): Promise<TableDetails[]> {
    const where = `WHERE TABLE_SCHEMA = ${literal(database)}`
    const found = new Map<string, TableDetails>()
    const of = (name: unknown) => {
      const table = String(name)
      if (!found.has(table)) found.set(table, { table, indexes: [], constraints: [] })
      return found.get(table)!
    }
    const estimate = (value: Cell | undefined) => (value === null || Number(value) < 0 ? undefined : Number(value))
    for (const [name, rows, bytes] of await this.rows(
      `SELECT TABLE_NAME, TABLE_ROWS, DATA_LENGTH + INDEX_LENGTH FROM information_schema.TABLES ${where} AND TABLE_TYPE = 'BASE TABLE'`,
    )) Object.assign(of(name), { rows: estimate(rows), bytes: estimate(bytes) })

    const indexes = new Map<string, { table: unknown; head: string; columns: string[] }>()
    for (const [table, index, nonUnique, type, column, prefix] of await this.rows(
      'SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, INDEX_TYPE, COLUMN_NAME, SUB_PART FROM information_schema.STATISTICS ' +
        `${where} ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
    )) {
      const key = JSON.stringify([table, index])
      if (!indexes.has(key)) {
        const kind = index === 'PRIMARY' ? 'primary key' : Number(nonUnique) ? 'index' : 'unique index'
        indexes.set(key, { table, head: `${kind} ${index} using ${type}`, columns: [] })
      }
      indexes.get(key)!.columns.push(`${column ?? '(expression)'}${prefix === null ? '' : `(${prefix})`}`)
    }
    for (const { table, head, columns } of indexes.values()) of(table).indexes.push(`${head} (${columns.join(', ')})`)

    const keys = new Map<string, { table: unknown; name: unknown; target: string; from: unknown[]; to: unknown[] }>()
    for (const [table, name, column, schema, other, otherColumn] of await this.rows(
      'SELECT TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME ' +
        `FROM information_schema.KEY_COLUMN_USAGE ${where} AND REFERENCED_TABLE_NAME IS NOT NULL ` +
        'ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION',
    )) {
      const key = JSON.stringify([table, name])
      const target = schema === database ? String(other) : `${schema}.${other}`
      if (!keys.has(key)) keys.set(key, { table, name, target, from: [], to: [] })
      keys.get(key)!.from.push(column)
      keys.get(key)!.to.push(otherColumn)
    }
    for (const k of keys.values()) {
      of(k.table).constraints.push(`foreign key ${k.name} (${k.from.join(', ')}) references ${k.target} (${k.to.join(', ')})`)
    }
    return [...found.values()]
  }

  listNamespaces(): Promise<string[]> {
    return this.getDatabases()
  }

  listTables(database: string): Promise<TableInfo[]> {
    return this.getTables(database)
  }

  listColumns(database: string, table: string): Promise<ColumnInfo[]> {
    return this.getColumns(database, table)
  }

  async executeQuery(request: QueryRequest): Promise<QueryResult> {
    const session = this.require()
    if (this.running) throw new MySqlError('A query is already running on this connection', 'BUSY')
    const executionId = request.executionId ?? randomUUID()
    this.running = executionId
    const started = performance.now()
    const maxRows = request.maxRows ?? 1000
    const resultSets: ResultSet[] = []
    let current: ResultSet | undefined
    try {
      if (request.database) await session.useDatabase(request.database)
      for await (const event of session.stream(request.sql)) {
        if (event.type === 'columns') {
          current = {
            columns: event.columns.map((c) => ({ name: c.name, type: c.typeName })),
            rows: [], truncated: false, affectedRows: '0', insertId: '0', warnings: 0,
          }
          resultSets.push(current)
        } else if (event.type === 'row') {
          if (current!.rows.length < maxRows) current!.rows.push(event.row)
          else current!.truncated = true
        } else {
          const { type: _, ...summary } = event
          if (current) current.warnings = summary.warnings
          else resultSets.push({ columns: [], rows: [], truncated: false, ...summary })
          current = undefined
        }
      }
      return { executionId, resultSets, durationMs: performance.now() - started }
    } finally {
      this.running = undefined
    }
  }

  async cancelQuery(executionId: string): Promise<void> {
    if (this.running === executionId) await this.require().cancel()
  }

  private async statement(sql: string): Promise<void> {
    for await (const _ of this.require().stream(sql));
  }

  beginTransaction(): Promise<void> { return this.statement('START TRANSACTION') }
  commitTransaction(): Promise<void> { return this.statement('COMMIT') }
  rollbackTransaction(): Promise<void> { return this.statement('ROLLBACK') }
}

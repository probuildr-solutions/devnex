// PostgreSQL implementation of the relational DatabaseDriver contract.
// A session is bound to one database, so the explorer browses the schemas inside it.
import { randomUUID } from 'node:crypto'
import type {
  ColumnInfo, DatabaseDriver, QueryRequest, QueryResult, ResultSet, TableDetails, TableInfo,
} from '../../../packages/contracts/driver.ts'
import type { Cell } from '../../index.ts'
import { PgConnection, type PgConfig } from './connection.ts'
import { PgError } from './protocol.ts'

/** A string literal that needs no escaping, whatever standard_conforming_strings is set to. */
export function literal(value: string): string {
  return `convert_from(decode('${Buffer.from(value, 'utf8').toString('hex')}', 'hex'), 'UTF8')`
}

export function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`
}

export class PostgresDriver implements DatabaseDriver {
  readonly id = 'postgresql'
  readonly name = 'PostgreSQL'
  readonly version = '0.1.0'

  private config?: PgConfig
  private session?: PgConnection
  private metadata?: PgConnection
  private running?: string

  async connect(config: PgConfig): Promise<void> {
    await this.disconnect()
    this.session = await PgConnection.connect(config)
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

  private require(): PgConnection {
    if (!this.session) throw new PgError('Not connected', 'CLOSED')
    if (this.session.closed) throw new PgError('Connection lost. Reconnect to continue.', 'CONNECTION_LOST')
    return this.session
  }

  async testConnection(): Promise<{ ok: true; serverVersion: string; secure: boolean; latencyMs: number }> {
    const session = this.require()
    const started = performance.now()
    for await (const _ of session.stream('SELECT 1'));
    return { ok: true, serverVersion: session.serverVersion, secure: session.secure, latencyMs: performance.now() - started }
  }

  // Metadata uses its own session so browsing stays responsive during long queries.
  private async rows(sql: string): Promise<Cell[][]> {
    this.require()
    if (!this.metadata || this.metadata.closed) this.metadata = await PgConnection.connect(this.config!)
    const out: Cell[][] = []
    for await (const event of this.metadata.stream(sql)) if (event.type === 'row') out.push(event.row)
    return out
  }

  async getDatabases(): Promise<string[]> {
    const rows = await this.rows('SELECT datname FROM pg_catalog.pg_database WHERE NOT datistemplate ORDER BY datname')
    return rows.map((r) => String(r[0]))
  }

  private assertCurrent(database: string): void {
    if (database !== (this.config!.database || 'postgres')) {
      throw new PgError('A PostgreSQL connection can only browse its own database', 'UNSUPPORTED')
    }
  }

  async getSchemas(database: string): Promise<string[]> {
    this.require()
    this.assertCurrent(database)
    return this.listNamespaces()
  }

  async listNamespaces(): Promise<string[]> {
    const rows = await this.rows(
      "SELECT nspname FROM pg_catalog.pg_namespace WHERE nspname !~ '^pg_(toast|temp_)' " +
        "ORDER BY nspname IN ('pg_catalog', 'information_schema'), nspname",
    )
    return rows.map((r) => String(r[0]))
  }

  async getTables(database: string, schema = 'public'): Promise<TableInfo[]> {
    this.require()
    this.assertCurrent(database)
    return this.listTables(schema)
  }

  async listTables(schema: string): Promise<TableInfo[]> {
    const rows = await this.rows(
      'SELECT c.relname, c.relkind FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ' +
        `WHERE n.nspname = ${literal(schema)} AND c.relkind IN ('r', 'p', 'v', 'm', 'f') ORDER BY c.relname`,
    )
    return rows.map((r) => ({ name: String(r[0]), type: r[1] === 'v' || r[1] === 'm' ? 'view' : 'table' }))
  }

  async getColumns(database: string, table: string, schema = 'public'): Promise<ColumnInfo[]> {
    this.require()
    this.assertCurrent(database)
    return this.listColumns(schema, table)
  }

  async listColumns(schema: string, table: string): Promise<ColumnInfo[]> {
    const rows = await this.rows(
      'SELECT a.attname, pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnotnull, ' +
        'EXISTS (SELECT 1 FROM pg_catalog.pg_index i WHERE i.indrelid = c.oid AND i.indisprimary AND a.attnum = ANY (i.indkey)) ' +
        'FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid = a.attrelid ' +
        'JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ' +
        `WHERE n.nspname = ${literal(schema)} AND c.relname = ${literal(table)} AND a.attnum > 0 AND NOT a.attisdropped ` +
        'ORDER BY a.attnum',
    )
    return rows.map((r) => ({
      name: String(r[0]), type: String(r[1]), nullable: r[2] !== 'true', key: r[3] === 'true' ? 'PRI' : '',
    }))
  }

  async describeTables(schema: string): Promise<TableDetails[]> {
    const tables =
      'FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ' +
      `WHERE n.nspname = ${literal(schema)} AND c.relkind IN ('r', 'p', 'm')`
    const found = new Map<string, TableDetails>()
    const of = (name: unknown) => {
      const table = String(name)
      if (!found.has(table)) found.set(table, { table, indexes: [], constraints: [] })
      return found.get(table)!
    }
    const estimate = (value: Cell | undefined) => (value === null || Number(value) < 0 ? undefined : Number(value))
    for (const [name, rows, bytes] of await this.rows(
      `SELECT c.relname, c.reltuples::bigint, pg_catalog.pg_total_relation_size(c.oid) ${tables}`,
    )) Object.assign(of(name), { rows: estimate(rows), bytes: estimate(bytes) })
    for (const [name, definition] of await this.rows(
      'SELECT c.relname, pg_catalog.pg_get_indexdef(i.indexrelid) FROM pg_catalog.pg_index i ' +
        'JOIN pg_catalog.pg_class c ON c.oid = i.indrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ' +
        `WHERE n.nspname = ${literal(schema)} ORDER BY 1, 2`,
    )) of(name).indexes.push(String(definition))
    for (const [name, constraint, definition] of await this.rows(
      'SELECT c.relname, k.conname, pg_catalog.pg_get_constraintdef(k.oid) FROM pg_catalog.pg_constraint k ' +
        'JOIN pg_catalog.pg_class c ON c.oid = k.conrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ' +
        `WHERE n.nspname = ${literal(schema)} AND k.contype IN ('p', 'u', 'f', 'c', 'x') ORDER BY 1, 2`,
    )) of(name).constraints.push(`${constraint}: ${definition}`)
    return [...found.values()]
  }

  /** `request.database` names the schema to put first on the search path. */
  async executeQuery(request: QueryRequest): Promise<QueryResult> {
    const session = this.require()
    if (this.running) throw new PgError('A query is already running on this connection', 'BUSY')
    const executionId = request.executionId ?? randomUUID()
    this.running = executionId
    const started = performance.now()
    const maxRows = request.maxRows ?? 1000
    const resultSets: ResultSet[] = []
    let current: ResultSet | undefined
    const empty = (): ResultSet => ({
      columns: [], rows: [], truncated: false, affectedRows: '0', insertId: '0', warnings: 0,
    })
    try {
      // A failed transaction rejects everything but ROLLBACK, so leave the path alone then.
      if (request.database && session.status !== 'E') {
        await this.statement(`SET search_path TO ${quoteIdentifier(request.database)}, public`)
      }
      for await (const event of session.stream(request.sql)) {
        if (event.type === 'columns') {
          current = { ...empty(), columns: event.columns.map((c) => ({ name: c.name, type: c.typeName })) }
          resultSets.push(current)
        } else if (event.type === 'row') {
          if (current!.rows.length < maxRows) current!.rows.push(event.row)
          else current!.truncated = true
        } else {
          if (!current) resultSets.push({ ...empty(), affectedRows: event.affectedRows })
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

  private async statement(sql: string): Promise<string> {
    let tag = ''
    for await (const event of this.require().stream(sql)) if (event.type === 'end') tag = event.tag
    return tag
  }

  async beginTransaction(): Promise<void> {
    await this.statement('BEGIN')
  }

  async commitTransaction(): Promise<void> {
    // COMMIT on a failed transaction "succeeds" but rolls back; say so.
    if ((await this.statement('COMMIT')) === 'ROLLBACK') {
      throw new PgError('The transaction had failed, so it was rolled back', '25P02')
    }
  }

  async rollbackTransaction(): Promise<void> {
    await this.statement('ROLLBACK')
  }
}

// Shared contract for relational database drivers (plan section 10.1).
export type Cell = string | number | Uint8Array | null

export interface TableInfo {
  name: string
  type: 'table' | 'view'
}

export interface ColumnInfo {
  name: string
  type: string
  nullable: boolean
  key: string
}

/** What the catalogue knows about a table beyond its columns. */
export interface TableDetails {
  table: string
  /** The server's estimate, not a count. */
  rows?: number
  bytes?: number
  indexes: string[]
  constraints: string[]
}

export interface QueryRequest {
  sql: string
  executionId?: string
  database?: string
  /** Rows kept per result set; the rest are read and discarded. */
  maxRows?: number
}

export interface ResultSet {
  columns: { name: string; type: string }[]
  rows: Cell[][]
  truncated: boolean
  affectedRows: string
  insertId: string
  warnings: number
}

export interface QueryResult {
  executionId: string
  resultSets: ResultSet[]
  durationMs: number
}

export interface ConnectionStatus {
  ok: true
  serverVersion: string
  secure: boolean
  latencyMs: number
}

export interface DatabaseDriver<Config = any> {
  readonly id: string
  readonly name: string
  readonly version: string
  connect(config: Config): Promise<void>
  disconnect(): Promise<void>
  testConnection(): Promise<ConnectionStatus>
  getDatabases(): Promise<string[]>
  getSchemas(database: string): Promise<string[]>
  getTables(database: string, schema?: string): Promise<TableInfo[]>
  getColumns(database: string, table: string, schema?: string): Promise<ColumnInfo[]>
  /** What the explorer lists at the top level: databases in MySQL, schemas in PostgreSQL. */
  listNamespaces(): Promise<string[]>
  listTables(namespace: string): Promise<TableInfo[]>
  listColumns(namespace: string, table: string): Promise<ColumnInfo[]>
  describeTables(namespace: string): Promise<TableDetails[]>
  executeQuery(request: QueryRequest): Promise<QueryResult>
  cancelQuery(executionId: string): Promise<void>
  beginTransaction(): Promise<void>
  commitTransaction(): Promise<void>
  rollbackTransaction(): Promise<void>
  dispose(): Promise<void>
}

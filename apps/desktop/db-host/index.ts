// Utility process that owns every database session, so a driver crash cannot take down the IDE.
import { MySqlDriver } from '../../../native/database-drivers/mysql/driver.ts'
import type { MySqlConfig } from '../../../native/database-drivers/mysql/connection.ts'
import { PostgresDriver } from '../../../native/database-drivers/postgresql/driver.ts'
import type { Engine } from '../../../packages/contracts/ipc.ts'
import { cancelJob, startJob, type JobRequest } from './jobs.ts'
import type { DatabaseDriver, QueryRequest, QueryResult } from '../../../packages/contracts/driver.ts'

export interface HostRequest {
  id: number
  method: string
  params: any
}

const drivers = new Map<string, DatabaseDriver>()
/** What each open connection was made with, so a transfer can open its own session. */
const configs = new Map<string, Config>()

type Config = MySqlConfig & { engine?: Engine }
const create = (engine?: Engine): DatabaseDriver => (engine === 'postgresql' ? new PostgresDriver() : new MySqlDriver())

function driver(id: string): DatabaseDriver {
  const found = drivers.get(id)
  if (!found) throw Object.assign(new Error('Not connected'), { code: 'CLOSED' })
  return found
}

// Binary cells are shown as hex; cap them so huge blobs do not flood the UI.
function displayable(result: QueryResult): QueryResult {
  for (const set of result.resultSets) {
    for (const row of set.rows) {
      row.forEach((cell, i) => {
        if (cell instanceof Uint8Array) {
          const hex = Buffer.from(cell.subarray(0, 64)).toString('hex')
          row[i] = `0x${hex}${cell.length > 64 ? `… (${cell.length} bytes)` : ''}`
        }
      })
    }
  }
  return result
}

const methods: Record<string, (p: any) => Promise<unknown>> = {
  async test({ engine, ...config }: Config) {
    const temporary = create(engine)
    await temporary.connect(config)
    try {
      return await temporary.testConnection()
    } finally {
      await temporary.disconnect()
    }
  },
  async connect({ connectionId, config: { engine, ...config } }: { connectionId: string; config: Config }) {
    await drivers.get(connectionId)?.disconnect()
    const next = create(engine)
    await next.connect(config)
    drivers.set(connectionId, next)
    configs.set(connectionId, { ...config, engine })
    return next.testConnection()
  },
  async disconnect({ connectionId }) {
    const found = drivers.get(connectionId)
    drivers.delete(connectionId)
    configs.delete(connectionId)
    await found?.disconnect()
  },
  databases: async ({ connectionId }) => driver(connectionId).listNamespaces(),
  tables: async ({ connectionId, database }) => driver(connectionId).listTables(database),
  columns: async ({ connectionId, database, table }) => driver(connectionId).listColumns(database, table),
  describe: async ({ connectionId, database }) => driver(connectionId).describeTables(database),
  async job({ connectionId, request }: { connectionId: string; request: JobRequest }) {
    const open = driver(connectionId)
    const { engine = 'mysql', ...config } = configs.get(connectionId)!
    if (request.kind === 'import') request.columns = await open.listColumns(request.database!, request.table)
    startJob(engine, config, request)
  },
  cancelJob: async ({ jobId }) => cancelJob(jobId),
  async query({ connectionId, ...request }: QueryRequest & { connectionId: string }) {
    return displayable(await driver(connectionId).executeQuery(request))
  },
  cancel: async ({ connectionId, executionId }) => driver(connectionId).cancelQuery(executionId),
  async transaction({ connectionId, action }) {
    const d = driver(connectionId)
    if (action === 'begin') return d.beginTransaction()
    return action === 'commit' ? d.commitTransaction() : d.rollbackTransaction()
  },
}

process.parentPort.on('message', async ({ data }: { data: HostRequest }) => {
  try {
    const value = await methods[data.method]!(data.params)
    process.parentPort.postMessage({ id: data.id, ok: true, value })
  } catch (error) {
    const e = error as Error & { code?: string }
    process.parentPort.postMessage({ id: data.id, ok: false, error: { message: e.message, code: e.code ?? 'ERROR' } })
  }
})

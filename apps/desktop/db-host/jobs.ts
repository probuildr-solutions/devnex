// Runs import and export jobs on sessions of their own.
import { basename } from 'node:path'
import { MySqlConnection, type MySqlConfig } from '../../../native/database-drivers/mysql/connection.ts'
import { PgConnection, type PgConfig } from '../../../native/database-drivers/postgresql/connection.ts'
import type { DataEvent, Job } from '../../../packages/contracts/data.ts'
import type { ColumnInfo } from '../../../packages/contracts/driver.ts'
import { Cancelled, exportRows, importRows, runScript, type JobContext } from '../../../packages/import-export/jobs.ts'
import { quoteName, type Engine } from '../../../packages/import-export/writers.ts'

export type JobRequest = { jobId: string; path: string; database?: string } & (
  | { kind: 'export'; source: { table: string } | { sql: string } }
  | { kind: 'import'; table: string; onError: 'rollback' | 'skip'; columns?: ColumnInfo[] }
  | { kind: 'script'; onError: 'stop' | 'skip' }
)

const MAX_JOBS = 4
const running = new Map<string, AbortController>()
const post = (events: DataEvent[]) => process.parentPort.postMessage({ event: events })

export const cancelJob = (jobId: string) => running.get(jobId)?.abort()

export function startJob(engine: Engine, config: MySqlConfig | PgConfig, request: JobRequest): void {
  if (running.size >= MAX_JOBS) throw new Error('Too many transfers are running; wait for one to finish')
  const controller = new AbortController()
  running.set(request.jobId, controller)
  const job: Job = {
    id: request.jobId, kind: request.kind, file: basename(request.path), state: 'running',
    count: 0, skipped: 0, done: 0, total: 0, problems: [],
  }
  const report = () => post([{ type: 'job', job: { ...job } }])
  report()

  void (async () => {
    const session = engine === 'postgresql'
      ? await PgConnection.connect(config as PgConfig)
      : await MySqlConnection.connect(config as MySqlConfig)
    const interrupt = () => void session.cancel().catch(() => {})
    controller.signal.addEventListener('abort', interrupt)
    try {
      const run = async (sql: string) => {
        for await (const _ of session.stream(sql));
      }
      if (request.database) {
        if (engine === 'mysql') await (session as MySqlConnection).useDatabase(request.database)
        else await run(`SET search_path TO ${quoteName(engine, request.database)}, public`)
      }
      const context: JobContext = { engine, session, job, signal: controller.signal, report }
      if (request.kind === 'export') {
        const source = 'sql' in request.source ? request.source : { table: request.source.table, namespace: request.database! }
        await exportRows(context, source, request.path)
      } else if (request.kind === 'import') {
        await importRows(context, { namespace: request.database!, table: request.table, columns: request.columns! }, request.path, request.onError)
      } else await runScript(context, request.path, request.onError)
    } finally {
      controller.signal.removeEventListener('abort', interrupt)
      // Closing the session rolls back anything left open.
      await session.close()
    }
  })()
    .then(
      () => (job.state = 'done'),
      (error: Error) => {
        job.state = controller.signal.aborted || error instanceof Cancelled ? 'cancelled' : 'error'
        job.error = error.message
      },
    )
    .finally(() => {
      running.delete(request.jobId)
      report()
    })
}

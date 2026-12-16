// Import and export: validates requests, asks for files and confirms anything that writes.
import { extname } from 'node:path'
import type { DevNexApi, Profile } from '../../../packages/contracts/ipc.ts'
import { ExportInput, ImportInput, ScriptInput } from '../../../packages/contracts/data.ts'
import { z } from 'zod'

export interface DataDeps {
  profile(connectionId: string): Profile
  host: { call<T>(method: string, params: unknown): Promise<T> }
  dialogs: {
    confirm(message: string, detail: string, action: string): Promise<boolean>
    pickExport(name: string): Promise<string | null>
    pickImport(kind: 'rows' | 'script'): Promise<string | null>
  }
}

type DataMethods = Pick<DevNexApi, 'exportData' | 'importData' | 'runSqlFile' | 'cancelJob'>

const fileName = (name: string) => name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 80) || 'export'

export function createDataServices({ profile, host, dialogs }: DataDeps): DataMethods {
  return {
    async exportData(input) {
      const { jobId, connectionId, database, source } = ExportInput.parse(input)
      profile(connectionId)
      if ('table' in source && !database) throw new Error('Choose the database of the table')
      const path = await dialogs.pickExport(fileName('table' in source ? source.table : 'query'))
      if (!path) return false
      if (!['.csv', '.json', '.sql'].includes(extname(path).toLowerCase())) {
        throw new Error('Save the file as .csv, .json or .sql')
      }
      await host.call('job', { connectionId, request: { kind: 'export', jobId, database, source, path } })
      return true
    },
    async importData(input) {
      const { jobId, connectionId, database, table, onError } = ImportInput.parse(input)
      const { name } = profile(connectionId)
      const path = await dialogs.pickImport('rows')
      if (!path) return false
      if (!(await dialogs.confirm(`Import into ${database}.${table} on "${name}"?`, path, 'Import'))) return false
      await host.call('job', { connectionId, request: { kind: 'import', jobId, database, table, onError, path } })
      return true
    },
    async runSqlFile(input) {
      const { jobId, connectionId, database, onError } = ScriptInput.parse(input)
      const { name } = profile(connectionId)
      const path = await dialogs.pickImport('script')
      if (!path) return false
      const detail = `${path}\n\nEvery statement in the file will run, including any that delete or change data.`
      if (!(await dialogs.confirm(`Run this SQL file on "${name}"?`, detail, 'Run file'))) return false
      await host.call('job', { connectionId, request: { kind: 'script', jobId, database, onError, path } })
      return true
    },
    async cancelJob(jobId) {
      await host.call('cancelJob', { jobId: z.uuid().parse(jobId) })
    },
  }
}

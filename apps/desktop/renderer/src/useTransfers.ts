// Starting imports and exports, and following their progress.
import { useEffect } from 'react'
import type { DataEvent, Job } from '../../../../packages/contracts/data.ts'
import { api } from './api.ts'
import type { JobRun } from './JobCard.tsx'

interface Where {
  connectionId: string
  connectionName: string
  hue: number
  database?: string
}

export function useTransfers({ say, add, apply }: {
  say(text: string, bad?: boolean): void
  add(run: JobRun): void
  /** Applies a change to one job card, or to every running one. */
  apply(id: string | undefined, job: Job | undefined, error?: string): void
}) {
  useEffect(
    () =>
      api.onDataEvents((events: DataEvent[]) => {
        for (const event of events) {
          if (event.type === 'job') apply(event.job.id, event.job)
          else apply(undefined, undefined, 'The database process stopped')
        }
      }),
    [apply],
  )

  /** The card appears only once the user has chosen a file. */
  const start = async (title: string, where: Where, call: (jobId: string) => Promise<boolean>) => {
    const id = crypto.randomUUID()
    const early: Job[] = []
    const stop = api.onDataEvents((events) => {
      for (const e of events) if (e.type === 'job' && e.job.id === id) early.push(e.job)
    })
    try {
      if (!(await call(id))) return
      add({
        kind: 'job', id, title, connectionName: where.connectionName, hue: where.hue,
        startedAt: Date.now(), status: 'running',
      })
      // A quick job can finish before the card exists.
      const latest = early.at(-1)
      if (latest) apply(id, latest)
    } catch (e) {
      say((e as Error).message, true)
    } finally {
      // Events may still be on their way for a moment after the call returns.
      setTimeout(() => {
        stop()
        const latest = early.at(-1)
        if (latest) apply(id, latest)
      }, 500)
    }
  }

  return {
    exportTable: (where: Where, table: string) =>
      start(`Export ${where.database}.${table}`, where, (jobId) =>
        api.exportData({ jobId, connectionId: where.connectionId, database: where.database, source: { table } })),
    exportQuery: (where: Where, sql: string) =>
      start(`Export query: ${sql.replace(/\s+/g, ' ').slice(0, 120)}`, where, (jobId) =>
        api.exportData({ jobId, connectionId: where.connectionId, database: where.database, source: { sql } })),
    importTable: (where: Where & { database: string }, table: string, onError: 'rollback' | 'skip') =>
      start(`Import into ${where.database}.${table}`, where, (jobId) =>
        api.importData({ jobId, connectionId: where.connectionId, database: where.database, table, onError })),
    runFile: (where: Where, onError: 'stop' | 'skip') =>
      start('Run SQL file', where, (jobId) =>
        api.runSqlFile({ jobId, connectionId: where.connectionId, database: where.database, onError })),
    cancel: (id: string) => void api.cancelJob(id).catch((e: Error) => say(e.message, true)),
  }
}

// The schema browser: databases as chips, tables as cards that unfold into columns.
import { useCallback, useEffect, useState } from 'react'
import type { ColumnInfo, TableInfo } from '../../../../packages/contracts/driver.ts'
import { api } from './api.ts'

function TableCard({ connectionId, database, table, onPreview, onExport, onImport }: {
  connectionId: string
  database: string
  table: TableInfo
  onPreview(database: string, table: string): void
  onExport(table: string): void
  onImport(table: string): void
}) {
  const [columns, setColumns] = useState<ColumnInfo[]>()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string>()

  const toggle = async () => {
    setOpen(!open)
    if (open) return
    setError(undefined)
    try {
      setColumns(await api.columns({ connectionId, database, table: table.name }))
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <div className={`rounded-xl border ${open ? 'border-accent/50 bg-raised' : 'border-line'}`}>
      <div className="flex items-center">
        <button className="row min-w-0 flex-1 py-1.5 hover:bg-transparent" aria-expanded={open} onClick={toggle}>
          <span className="truncate">{table.name}</span>
          {table.type === 'view' && <span className="rounded-full border border-line px-1.5 text-[10px] text-muted">view</span>}
        </button>
        <button className="ghost px-1.5" title={`Export ${table.name}`} onClick={() => onExport(table.name)}>⤓</button>
        {table.type === 'table' && <button className="ghost px-1.5" title={`Import into ${table.name}`} onClick={() => onImport(table.name)}>⤒</button>}
        <button className="ghost mr-1 text-accent" title={`Query first 100 rows of ${table.name}`} onClick={() => onPreview(database, table.name)}>▶</button>
      </div>
      {open && (
        <div className="space-y-0.5 border-t border-line px-2.5 py-1.5 font-mono text-[11px]">
          {error && <div className="text-danger">{error}</div>}
          {columns?.map((c) => (
            <div key={c.name} className="flex gap-2">
              <span className={c.key === 'PRI' ? 'text-accent' : ''} title={c.key === 'PRI' ? 'Primary key' : undefined}>
                {c.key === 'PRI' ? '◆' : '·'}
              </span>
              <span className="truncate">{c.name}</span>
              <span className="ml-auto truncate text-muted">{c.type}{c.nullable ? '?' : ''}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function Atlas({ connectionId, database, onDatabase, onPreview, onExport, onImport, onRunFile, onAnalyse }: {
  connectionId: string
  database?: string
  onDatabase(name: string): void
  onPreview(database: string, table: string): void
  onExport(table: string): void
  onImport(table: string): void
  onRunFile(): void
  onAnalyse(): void
}) {
  const [databases, setDatabases] = useState<string[]>()
  const [tables, setTables] = useState<TableInfo[]>()
  const [filter, setFilter] = useState('')
  const [error, setError] = useState<string>()
  const [version, setVersion] = useState(0)
  const fail = useCallback((e: Error) => setError(e.message), [])

  useEffect(() => {
    setError(undefined)
    api.databases(connectionId).then(setDatabases, fail)
  }, [connectionId, version, fail])

  useEffect(() => {
    setTables(undefined)
    if (!database) return
    let stale = false
    api.tables({ connectionId, database }).then((t) => !stale && setTables(t), fail)
    return () => { stale = true }
  }, [connectionId, database, version, fail])

  const shown = tables?.filter((t) => t.name.toLowerCase().includes(filter.toLowerCase()))

  return (
    <aside className="glass rise flex w-(--atlas,18rem) shrink-0 flex-col gap-2 overflow-hidden p-3" aria-label="Database explorer">
      <div className="flex items-center">
        <h2 className="flex-1 text-sm font-semibold">Atlas</h2>
        {database && <button className="ghost text-accent" title={`Analyse the structure of ${database} with AI`} onClick={onAnalyse}>✦ Analyse</button>}
        <button className="ghost" title="Run a SQL file" onClick={onRunFile}>Run file…</button>
        <button className="ghost" title="Refresh" onClick={() => setVersion((v) => v + 1)}>⟳</button>
      </div>
      {error && <p className="text-danger">{error}</p>}
      <div className="flex max-h-32 shrink-0 flex-wrap gap-1 overflow-auto">
        {databases?.map((db) => (
          <button
            key={db}
            data-database={db}
            aria-pressed={db === database}
            className={`cursor-pointer rounded-full border px-2.5 py-0.5 ${db === database ? 'border-accent bg-accent text-on-accent' : 'border-line text-muted hover:text-text'}`}
            onClick={() => { setFilter(''); onDatabase(db) }}
          >
            {db}
          </button>
        ))}
      </div>
      {database ? (
        <>
          <input className="field" placeholder={`Find in ${database}`} value={filter} onChange={(e) => setFilter(e.target.value)} />
          <div className="fade-y min-h-0 flex-1 space-y-1 overflow-auto">
            {shown?.map((t) => (
              <TableCard key={`${database}.${t.name}.${version}`} connectionId={connectionId} database={database} table={t} onPreview={onPreview} onExport={onExport} onImport={onImport} />
            ))}
            {shown?.length === 0 && <p className="text-muted">No tables match.</p>}
          </div>
        </>
      ) : (
        <p className="text-muted">Pick a database to chart its tables.</p>
      )}
    </aside>
  )
}

// One execution in the stream: the statement and what came back stay together.
import { useState } from 'react'
import type { QueryResult } from '../../../../packages/contracts/driver.ts'
import { ResultGrid } from './ResultGrid.tsx'

export interface Run {
  kind: 'sql'
  id: string
  sql: string
  connectionId: string
  connectionName: string
  database?: string
  hue: number
  startedAt: number
  status: 'running' | 'done' | 'error' | 'declined'
  result?: QueryResult
  error?: string
}

export function RunCard({ run, onReuse, onDismiss, onCancel, onExport, onFix }: {
  run: Run
  onReuse(sql: string): void
  onDismiss(): void
  onCancel(): void
  /** Runs the statement again and writes every row to a file. */
  onExport?(): void
  onFix(): void
}) {
  const [index, setIndex] = useState(0)
  const [folded, setFolded] = useState(false)
  const set = run.result?.resultSets[index]
  const rows = set?.columns.length ? set.rows.length : 0
  const tone = run.status === 'error' ? 'bg-danger' : run.status === 'declined' ? 'bg-warn' : 'bg-accent'

  return (
    <article className="glass rise relative overflow-hidden" style={{ '--hue': run.hue } as React.CSSProperties}>
      <div className={`absolute inset-y-0 left-0 w-1 ${tone}`} />
      <header className="flex items-center gap-2 py-1.5 pl-4 pr-2 text-xs text-muted">
        <span className="font-semibold text-text">{run.connectionName}</span>
        {run.database && <span>/ {run.database}</span>}
        <span>{new Date(run.startedAt).toLocaleTimeString()}</span>
        {run.result && <span>· {run.result.durationMs.toFixed(0)} ms</span>}
        {set && set.columns.length > 0 && <span>· {set.rows.length} row(s){set.truncated ? ' (limit reached)' : ''}</span>}
        <span className="flex-1" />
        {(run.result?.resultSets.length ?? 0) > 1 && run.result!.resultSets.map((_, i) => (
          <button key={i} className={`ghost ${i === index ? 'bg-raised text-text' : ''}`} onClick={() => setIndex(i)}>#{i + 1}</button>
        ))}
        {run.status === 'running' && <button className="btn" onClick={onCancel}>■ Cancel</button>}
        {onExport && run.status === 'done' && !!set?.columns.length && (
          <button className="ghost" title="Run again and save every row to a file" onClick={onExport}>Export</button>
        )}
        {run.status === 'error' && <button className="ghost text-accent" onClick={onFix}>✦ Fix with AI</button>}
        <button className="ghost" onClick={() => onReuse(run.sql)}>Reuse</button>
        {run.status !== 'running' && (
          <>
            <button className="ghost" aria-expanded={!folded} onClick={() => setFolded(!folded)}>{folded ? 'Unfold' : 'Fold'}</button>
            <button className="ghost" title="Remove from stream" onClick={onDismiss}>✕</button>
          </>
        )}
      </header>
      <pre className={`m-0 select-text overflow-auto whitespace-pre-wrap pb-2 pl-4 pr-3 font-mono text-xs ${folded ? 'line-clamp-1' : 'max-h-24'}`}>{run.sql}</pre>

      {run.status === 'running' && (
        <div className="h-0.5 overflow-hidden bg-line"><div className="sweep h-full w-1/4 bg-accent" /></div>
      )}
      {!folded && run.status === 'error' && <p role="alert" className="select-text border-t border-line py-2 pl-4 pr-3 text-danger">{run.error}</p>}
      {!folded && run.status === 'declined' && <p className="border-t border-line py-2 pl-4 text-warn">Not run.</p>}
      {!folded && set && (
        <div className="border-t border-line pl-1" style={rows || set.columns.length ? { height: Math.min(340, 26 + rows * 24 + 18) } : undefined}>
          <ResultGrid key={index} set={set} />
        </div>
      )}
    </article>
  )
}

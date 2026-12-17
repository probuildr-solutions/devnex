// An answer in the stream. Its SQL is only ever loaded into the editor, never run.
import type { AiAnswer } from '../../../../packages/contracts/ai.ts'

export interface AiRun {
  kind: 'ai'
  id: string
  title: string
  model: string
  hue: number
  startedAt: number
  status: 'running' | 'done' | 'error' | 'cancelled'
  answer?: AiAnswer
  error?: string
}

export function AiCard({ run, onUse, onFollowUp, onCancel, onDismiss }: {
  run: AiRun
  onUse(sql: string): void
  onFollowUp(): void
  onCancel(): void
  onDismiss(): void
}) {
  const statements = run.answer?.statements ?? []
  return (
    <article className="glass rise relative overflow-hidden" style={{ '--hue': run.hue } as React.CSSProperties}>
      <div className={`absolute inset-y-0 left-0 w-1 ${run.status === 'error' ? 'bg-danger' : 'bg-accent'}`} />
      <header className="flex items-center gap-2 py-1.5 pl-4 pr-2 text-xs text-muted">
        <span className="font-semibold text-accent">✦ AI</span>
        <span className="min-w-0 truncate font-semibold text-text">{run.title}</span>
        <span className="whitespace-nowrap">{run.model}</span>
        <span className="whitespace-nowrap">{new Date(run.startedAt).toLocaleTimeString()}</span>
        {run.status === 'cancelled' && <span className="text-warn">· Cancelled</span>}
        <span className="flex-1" />
        {statements.length === 1 && <button className="btn" onClick={() => onUse(statements[0]!)}>Load into editor</button>}
        {statements.length > 1 && (
          <select className="field w-auto py-0.5" aria-label="Load a statement into the editor" value="" onChange={(e) => onUse(statements[Number(e.target.value)]!)}>
            <option value="" disabled>Load a statement… ({statements.length})</option>
            {statements.map((sql, i) => <option key={i} value={i}>{i + 1}. {sql.replace(/\s+/g, ' ').slice(0, 60)}</option>)}
          </select>
        )}
        {run.status === 'done' && <button className="ghost text-accent" onClick={onFollowUp}>↳ Follow up</button>}
        {run.status === 'running'
          ? <button className="btn" onClick={onCancel}>■ Cancel</button>
          : <button className="ghost" title="Remove from stream" onClick={onDismiss}>✕</button>}
      </header>
      {run.status === 'running' && <div className="h-0.5 overflow-hidden bg-line"><div className="sweep h-full w-1/4 bg-accent" /></div>}
      {run.answer && (
        <div data-answer className="max-h-80 select-text overflow-auto whitespace-pre-wrap border-t border-line py-2 pl-4 pr-3 text-xs">{run.answer.text}</div>
      )}
      {run.answer?.truncated && <p className="m-0 pb-2 pl-4 text-xs text-warn">The answer reached the length limit and is incomplete.</p>}
      {run.error && <p role="alert" className="m-0 select-text border-t border-line py-2 pl-4 pr-3 text-danger">{run.error}</p>}
    </article>
  )
}

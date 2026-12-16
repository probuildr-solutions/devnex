// An import or export in the stream.
import type { Job } from '../../../../packages/contracts/data.ts'

export interface JobRun {
  kind: 'job'
  id: string
  title: string
  connectionName: string
  hue: number
  startedAt: number
  status: Job['state']
  job?: Job
  error?: string
}

export function JobCard({ run, onCancel, onDismiss }: { run: JobRun; onCancel(): void; onDismiss(): void }) {
  const { job } = run
  const label = { running: 'Running', done: 'Done', error: 'Failed', cancelled: 'Cancelled' }[run.status]
  const tone = run.status === 'done' ? 'bg-ok/15 text-ok' : run.status === 'error' ? 'bg-danger/15 text-danger' : 'bg-warn/15 text-warn'
  const percent = job?.total ? Math.round((job.done / job.total) * 100) : undefined
  const unit = job?.kind === 'script' ? 'statement(s)' : 'row(s)'

  return (
    <article className="glass rise relative overflow-hidden" style={{ '--hue': run.hue } as React.CSSProperties}>
      <div className={`absolute inset-y-0 left-0 w-1 ${run.status === 'error' ? 'bg-danger' : 'bg-accent'}`} />
      <header className="flex items-center gap-2 py-1.5 pl-4 pr-2 text-xs text-muted">
        <span data-status className={`rounded-full px-2 font-semibold ${tone}`}>{label}</span>
        <span className="font-semibold text-text">{run.connectionName}</span>
        <span>{new Date(run.startedAt).toLocaleTimeString()}</span>
        <span className="flex-1" />
        {run.status === 'running'
          ? <button className="btn" onClick={onCancel}>■ Cancel</button>
          : <button className="ghost" title="Remove from stream" onClick={onDismiss}>✕</button>}
      </header>
      <p className="m-0 select-text truncate pb-2 pl-4 pr-3 font-mono text-xs">
        {run.title}{job && <span className="text-muted"> · {job.file}</span>}
      </p>
      {run.status === 'running' && (
        <div className="h-0.5 overflow-hidden bg-line">
          {percent === undefined
            ? <div className="sweep h-full w-1/4 bg-accent" />
            : <div className="h-full bg-accent" style={{ width: `${percent}%` }} />}
        </div>
      )}
      {job && (
        <p data-summary className="m-0 border-t border-line py-2 pl-4 pr-3 text-xs">
          {job.count.toLocaleString()} {unit}
          {job.skipped > 0 && <span className="text-warn"> · {job.skipped.toLocaleString()} skipped</span>}
          {run.status === 'running' && percent !== undefined && <span className="text-muted"> · {percent}%</span>}
        </p>
      )}
      {run.error && <p role="alert" className="m-0 select-text pb-2 pl-4 pr-3 text-xs text-danger">{run.error}</p>}
      {job && job.problems.length > 0 && (
        <ul className="m-0 max-h-32 select-text list-none overflow-auto border-t border-line py-1 pl-4 pr-3 font-mono text-[11px] text-warn">
          {job.problems.map((p, i) => <li key={i}>{p}</li>)}
        </ul>
      )}
    </article>
  )
}

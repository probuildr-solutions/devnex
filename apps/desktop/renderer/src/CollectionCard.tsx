// Running a whole collection: each request in order, as it was saved, with its own environment.
import { evaluate } from '../../../../packages/core/assertions.ts'
import type { HttpResponseData, SavedRequest, StoredCall } from '../../../../packages/contracts/http.ts'
import { Loader } from './Hud.tsx'

export interface CollectionStep {
  requestId: string
  name: string
  method: string
  state: 'waiting' | 'running' | 'passed' | 'failed' | 'skipped'
  status?: number
  ms?: number
  /** Checks that passed, of those the request has. */
  checks?: [number, number]
  error?: string
}

export interface CollectionRun {
  kind: 'collection'
  id: string
  title: string
  startedAt: number
  status: 'running' | 'done' | 'error' | 'cancelled'
  steps: CollectionStep[]
}

/** A call passes when it was answered below 400, its checks hold and its captures were saved. */
function judge(saved: SavedRequest, response: HttpResponseData): Partial<CollectionStep> {
  const checks = evaluate(saved.request.assertions ?? [], response)
  const passed = checks.filter((c) => c.ok).length
  const lost = response.captured?.find((c) => !c.ok)
  const error = response.status >= 400 ? response.statusText
    : passed < checks.length ? `${checks.length - passed} check(s) failed`
    : lost ? `${lost.name} was not saved: ${lost.detail}`
    : undefined
  return { state: error ? 'failed' : 'passed', error, status: response.status, ms: Math.round(response.durationMs), checks: checks.length ? [passed, checks.length] : undefined }
}

export const stepsFor = (requests: SavedRequest[]): CollectionStep[] =>
  requests.map((r) => ({ requestId: r.id, name: r.name, method: r.request.method, state: 'waiting' }))

/** Stops at the first request that fails, since the ones after it usually depend on it. */
export async function runSteps(requests: SavedRequest[], { send, keep, show, stopped }: {
  send(saved: SavedRequest, executionId: string): Promise<HttpResponseData>
  keep(saved: SavedRequest, call: StoredCall): void
  show(steps: CollectionStep[], status: CollectionRun['status']): void
  stopped(): boolean
}): Promise<void> {
  const steps = stepsFor(requests)
  const set = (i: number, change: Partial<CollectionStep>) => { steps[i] = { ...steps[i]!, ...change } }
  let status: CollectionRun['status'] = 'done'
  for (const [i, saved] of requests.entries()) {
    if (stopped()) status = 'cancelled'
    if (status !== 'done') {
      set(i, { state: 'skipped' })
      continue
    }
    set(i, { state: 'running' })
    show([...steps], 'running')
    const call = { kind: 'http' as const, id: crypto.randomUUID(), request: saved.request, startedAt: Date.now() }
    try {
      const response = await send(saved, call.id)
      set(i, judge(saved, response))
      keep(saved, { ...call, status: 'done', response })
    } catch (e) {
      const error = (e as Error).message
      set(i, { state: 'failed', error })
      keep(saved, { ...call, status: 'error', error })
    }
    if (steps[i]!.state === 'failed') status = stopped() ? 'cancelled' : 'error'
  }
  show([...steps], status)
}

const TONE = { waiting: 'text-muted', running: 'text-accent', passed: 'text-ok', failed: 'text-danger', skipped: 'text-muted' }
const MARK = { waiting: '·', running: '▸', passed: '✓', failed: '✗', skipped: '–' }

export function CollectionCard({ run, onOpen, onCancel, onDismiss }: { run: CollectionRun; onOpen(requestId: string): void; onCancel(): void; onDismiss(): void }) {
  const passed = run.steps.filter((s) => s.state === 'passed').length
  const label = { running: 'Running', done: 'Passed', error: 'Failed', cancelled: 'Cancelled' }[run.status]
  const tone = run.status === 'done' ? 'bg-ok/15 text-ok' : run.status === 'error' ? 'bg-danger/15 text-danger' : 'bg-warn/15 text-warn'
  return (
    <article className="glass rise relative overflow-hidden">
      <div className={`absolute inset-y-0 left-0 w-px ${run.status === 'error' ? 'bg-danger' : 'bg-accent'}`} />
      <header className="flex items-center gap-2 py-1.5 pl-4 pr-2 text-xs text-muted">
        <span data-status className={`rounded-full px-2 font-semibold ${tone}`}>{label}</span>
        <span className="font-semibold text-text">{run.title}</span>
        <span>{new Date(run.startedAt).toLocaleTimeString()}</span>
        <span>· {passed} of {run.steps.length} passed</span>
        <span className="flex-1" />
        {run.status === 'running'
          ? <button className="btn" onClick={onCancel}>■ Cancel</button>
          : <button className="ghost" title="Remove from stream" onClick={onDismiss}>✕</button>}
      </header>
      {run.status === 'running' && <Loader label="RUNNING" />}
      <div className="fade-y max-h-80 overflow-auto border-t border-line py-1">
        {run.steps.map((s) => (
          <button key={s.requestId} data-step={s.state} className="row font-mono text-xs" title="Open this request" onClick={() => onOpen(s.requestId)}>
            <span className={`w-4 shrink-0 ${TONE[s.state]}`}>{MARK[s.state]}</span>
            <span className="w-14 shrink-0 text-accent">{s.method}</span>
            <span className="shrink-0 font-semibold">{s.name}</span>
            <span className={`truncate ${TONE[s.state]}`}>
              {[s.status, s.ms !== undefined && `${s.ms} ms`, s.checks && `${s.checks[0]}/${s.checks[1]} checks`, s.error, s.state === 'skipped' && 'not sent'].filter(Boolean).join(' · ')}
            </span>
          </button>
        ))}
      </div>
    </article>
  )
}

// An API call in the stream: what was asked and what came back.
import { useMemo, useState } from 'react'
import { evaluate } from '../../../../packages/core/assertions.ts'
import type { HttpResponseData, RequestSpec } from '../../../../packages/contracts/http.ts'

export interface HttpRun {
  kind: 'http'
  id: string
  request: RequestSpec
  environmentName?: string
  hue: number
  startedAt: number
  status: 'running' | 'done' | 'error'
  response?: HttpResponseData
  error?: string
}

/** Very large bodies would freeze the page if rendered whole. */
const SHOWN = 200_000

const size = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

export function HttpRunCard({ run, onReuse, onDismiss, onCancel, onDebug, onCopy }: {
  run: HttpRun
  onReuse(request: RequestSpec): void
  onDismiss(): void
  onCancel(): void
  onDebug(): void
  onCopy(): void
}) {
  const [view, setView] = useState<'body' | 'headers' | 'checks'>('body')
  const [raw, setRaw] = useState(false)
  const [folded, setFolded] = useState(false)
  const { response } = run
  const pretty = useMemo(() => {
    const text = response?.body
    if (!text || text.length > SHOWN * 5) return undefined
    try {
      return JSON.stringify(JSON.parse(text), null, 2)
    } catch {
      return undefined
    }
  }, [response])
  const checks = useMemo(() => (response ? evaluate(run.request.assertions ?? [], response) : []), [response, run.request])
  const passed = checks.filter((c) => c.ok).length
  const captured = response?.captured ?? []
  const saved = captured.filter((c) => c.ok).length
  const failed = run.status === 'error' || (response?.status ?? 0) >= 400
  const text = (!raw && pretty) || response?.body || ''
  const tone = failed ? 'bg-danger/15 text-danger' : (response?.status ?? 0) >= 300 ? 'bg-warn/15 text-warn' : 'bg-ok/15 text-ok'

  return (
    <article className="glass rise relative overflow-hidden" style={{ '--hue': run.hue } as React.CSSProperties}>
      <div className={`absolute inset-y-0 left-0 w-1 ${failed ? 'bg-danger' : 'bg-accent'}`} />
      <header className="flex items-center gap-2 py-1.5 pl-4 pr-2 text-xs text-muted">
        {response && <span data-status className={`rounded-full px-2 font-semibold ${tone}`}>{response.status} {response.statusText}</span>}
        {run.environmentName && <span className="font-semibold text-text">{run.environmentName}</span>}
        <span>{new Date(run.startedAt).toLocaleTimeString()}</span>
        {response && (
          <>
            <span>· {response.durationMs.toFixed(0)} ms (first byte {response.firstByteMs.toFixed(0)} ms)</span>
            <span>· {size(response.bodyBytes)}{response.truncated ? ' (truncated)' : ''}</span>
            {response.redirects > 0 && <span>· {response.redirects} redirect(s)</span>}
          </>
        )}
        {checks.length > 0 && (
          <button data-checks className={`rounded-full px-2 font-semibold ${passed === checks.length ? 'bg-ok/15 text-ok' : 'bg-danger/15 text-danger'}`} title="Show the checks" onClick={() => { setFolded(false); setView('checks') }}>
            {passed}/{checks.length} checks
          </button>
        )}
        {captured.length > 0 && (
          <button data-captures className={`rounded-full px-2 font-semibold ${saved === captured.length ? 'bg-ok/15 text-ok' : 'bg-danger/15 text-danger'}`} title="Show what was saved" onClick={() => { setFolded(false); setView('checks') }}>
            {saved}/{captured.length} saved
          </button>
        )}
        <span className="flex-1" />
        {run.status === 'running' && <button className="btn" onClick={onCancel}>■ Cancel</button>}
        {run.status !== 'running' && <button className="ghost text-accent" onClick={onDebug}>✦ Debug with AI</button>}
        <button className="ghost" title="Copy as a curl command" onClick={onCopy}>cURL</button>
        <button className="ghost" onClick={() => onReuse(run.request)}>Reuse</button>
        {run.status !== 'running' && (
          <>
            <button className="ghost" aria-expanded={!folded} onClick={() => setFolded(!folded)}>{folded ? 'Unfold' : 'Fold'}</button>
            <button className="ghost" title="Remove from stream" onClick={onDismiss}>✕</button>
          </>
        )}
      </header>
      <div className="select-text truncate pb-2 pl-4 pr-3 font-mono text-xs" title={response?.finalUrl ?? run.request.url}>
        <span className="mr-2 font-semibold text-accent">{run.request.method}</span>{run.request.url}
      </div>

      {run.status === 'running' && <div className="h-0.5 overflow-hidden bg-line"><div className="sweep h-full w-1/4 bg-accent" /></div>}
      {!folded && run.error && <p role="alert" className="select-text border-t border-line py-2 pl-4 pr-3 text-danger">{run.error}</p>}
      {!folded && response && (
        <div className="border-t border-line">
          <div className="flex gap-1 pl-3 pt-1 text-xs">
            <button className={`ghost ${view === 'body' ? 'bg-raised text-text' : ''}`} onClick={() => setView('body')}>Body</button>
            <button className={`ghost ${view === 'headers' ? 'bg-raised text-text' : ''}`} onClick={() => setView('headers')}>Headers {response.headers.length}</button>
            {checks.length + captured.length > 0 && <button className={`ghost ${view === 'checks' ? 'bg-raised text-text' : ''}`} onClick={() => setView('checks')}>Checks {passed + saved}/{checks.length + captured.length}</button>}
            {view === 'body' && pretty && <button className="ghost" onClick={() => setRaw(!raw)}>{raw ? 'Pretty' : 'Raw'}</button>}
          </div>
          <div className="max-h-80 select-text overflow-auto py-2 pl-4 pr-3 font-mono text-xs">
            {view === 'checks' ? (
              [...checks, ...captured.map((c) => ({ ok: c.ok, label: `${c.ok ? 'saved' : 'did not save'} {{${c.name}}}`, detail: c.detail }))].map((c, i) => (
                <div key={i} data-check={c.ok ? 'pass' : 'fail'} className="break-all">
                  <span className={c.ok ? 'text-ok' : 'text-danger'}>{c.ok ? '✓' : '✗'}</span> {c.label}
                  {c.detail && <span className="text-muted"> — {c.detail}</span>}
                </div>
              ))
            ) : view === 'headers' ? (
              response.headers.map(([name, value], i) => (
                <div key={i} className="break-all"><span className="text-muted">{name}:</span> {value}</div>
              ))
            ) : response.body === null ? (
              <p className="m-0 text-muted">Binary or undecodable body, {size(response.bodyBytes)}.</p>
            ) : (
              <pre data-body className="m-0 whitespace-pre-wrap break-all">{text ? text.slice(0, SHOWN) : '(empty body)'}{text.length > SHOWN ? '\n… (display limit reached)' : ''}</pre>
            )}
          </div>
        </div>
      )}
    </article>
  )
}

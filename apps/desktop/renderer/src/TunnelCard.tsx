// A running tunnel in the stream.
export interface TunnelRun {
  kind: 'tunnel'
  id: string
  tunnelId: string
  name: string
  serverName: string
  tunnelKind: 'local' | 'remote' | 'dynamic'
  /** Where connections go; empty for a SOCKS proxy. */
  target: string
  hue: number
  startedAt: number
  status: 'connecting' | 'open' | 'closed' | 'error'
  port?: number
  connections: number
  received: number
  sent: number
  reason?: string
  error?: string
}

const size = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`

export function describeTunnel(kind: TunnelRun['tunnelKind'], port: number | undefined, target: string, serverName: string) {
  const at = port || 'any port'
  if (kind === 'dynamic') return `SOCKS5 proxy on 127.0.0.1:${at}, leaving from ${serverName}`
  if (kind === 'remote') return `${serverName} port ${at} → ${target} from this computer`
  return `127.0.0.1:${at} → ${target} from ${serverName}`
}

export function TunnelCard({ run, onStop, onRestart, onDismiss }: {
  run: TunnelRun
  onStop(): void
  onRestart(): void
  onDismiss(): void
}) {
  const live = run.status === 'connecting' || run.status === 'open'
  const label = { connecting: 'Opening', open: 'Forwarding', closed: 'Closed', error: 'Failed' }[run.status]
  const tone = run.status === 'open' ? 'bg-ok/15 text-ok' : run.status === 'error' ? 'bg-danger/15 text-danger' : 'bg-warn/15 text-warn'

  return (
    <article className="glass rise relative overflow-hidden" style={{ '--hue': run.hue } as React.CSSProperties}>
      <div className={`absolute inset-y-0 left-0 w-1 ${run.status === 'error' ? 'bg-danger' : 'bg-accent'}`} />
      <header className="flex items-center gap-2 py-1.5 pl-4 pr-2 text-xs text-muted">
        <span data-status className={`rounded-full px-2 font-semibold ${tone}`}>{label}</span>
        <span className="font-semibold text-text">⇄ {run.name}</span>
        <span>{new Date(run.startedAt).toLocaleTimeString()}</span>
        {run.status === 'open' && (
          <span data-traffic>· {run.connections} open · ↓ {size(run.received)} · ↑ {size(run.sent)}</span>
        )}
        {run.reason && <span>· {run.reason}</span>}
        <span className="flex-1" />
        {live ? <button className="btn" onClick={onStop}>■ Stop</button> : (
          <>
            <button className="ghost" onClick={onRestart}>Start again</button>
            <button className="ghost" title="Remove from stream" onClick={onDismiss}>✕</button>
          </>
        )}
      </header>
      <p data-route data-port={run.port} className="m-0 select-text pb-2 pl-4 pr-3 font-mono text-xs">
        {describeTunnel(run.tunnelKind, run.port, run.target, run.serverName)}
      </p>
      {run.status === 'connecting' && <div className="h-0.5 overflow-hidden bg-line"><div className="sweep h-full w-1/4 bg-accent" /></div>}
      {run.error && <p role="alert" className="m-0 select-text border-t border-line py-2 pl-4 pr-3 text-danger">{run.error}</p>}
    </article>
  )
}

// A shell session in the stream.
import { useEffect, useRef, useState } from 'react'
import { terminal } from './terminals.ts'

export interface SshRun {
  kind: 'ssh'
  id: string
  serverId: string
  serverName: string
  target: string
  hue: number
  startedAt: number
  status: 'connecting' | 'open' | 'closed' | 'error'
  reason?: string
  error?: string
}

export function TerminalCard({ run, active, onActivate, onDisconnect, onReconnect, onForget, onDismiss }: {
  run: SshRun
  /** Whether the Atlas is showing this session's files. */
  active: boolean
  onActivate(): void
  onDisconnect(): void
  onReconnect(): void
  onForget(): void
  onDismiss(): void
}) {
  const host = useRef<HTMLDivElement>(null)
  const [tall, setTall] = useState(false)
  const live = run.status === 'connecting' || run.status === 'open'

  useEffect(() => {
    const container = host.current
    if (!container) return
    const { term, fit, element } = terminal(run.id)
    container.append(element)
    if (!term.element) term.open(element)
    const resize = new ResizeObserver(() => {
      if (container.clientWidth) fit.fit()
    })
    resize.observe(container)
    return () => resize.disconnect()
  }, [run.id])

  useEffect(() => {
    if (run.status === 'open') terminal(run.id).term.focus()
  }, [run.id, run.status])

  const label = { connecting: 'Connecting', open: 'Connected', closed: 'Closed', error: 'Failed' }[run.status]
  const tone = run.status === 'open' ? 'bg-ok/15 text-ok' : run.status === 'error' ? 'bg-danger/15 text-danger' : 'bg-warn/15 text-warn'

  return (
    <article className={`glass rise relative shrink-0 overflow-hidden ${active ? 'border-accent/60' : ''}`} style={{ '--hue': run.hue } as React.CSSProperties} onFocus={onActivate}>
      <div className={`absolute inset-y-0 left-0 w-1 ${run.status === 'error' ? 'bg-danger' : 'bg-accent'}`} />
      <header className="flex items-center gap-2 py-1.5 pl-4 pr-2 text-xs text-muted">
        <span data-status className={`rounded-full px-2 font-semibold ${tone}`}>{label}</span>
        <span className="font-semibold text-text">{run.serverName}</span>
        <span className="truncate font-mono">{run.target}</span>
        <span>{new Date(run.startedAt).toLocaleTimeString()}</span>
        {run.reason && <span>· {run.reason}</span>}
        <span className="flex-1" />
        {run.status === 'open' && !active && <button className="ghost" onClick={onActivate}>Files</button>}
        {live && <button className="btn" onClick={onDisconnect}>■ Disconnect</button>}
        {!live && <button className="ghost" onClick={onReconnect}>Reconnect</button>}
        <button className="ghost" onClick={() => setTall(!tall)}>{tall ? 'Shrink' : 'Expand'}</button>
        {!live && <button className="ghost" title="Remove from stream" onClick={onDismiss}>✕</button>}
      </header>
      {run.status === 'connecting' && <div className="h-0.5 overflow-hidden bg-line"><div className="sweep h-full w-1/4 bg-accent" /></div>}
      {run.error && (
        <div className="border-t border-line py-2 pl-4 pr-3">
          <p role="alert" className="m-0 select-text text-danger">{run.error}</p>
          {run.error.includes('Forget host key') && <button className="btn mt-2" onClick={onForget}>Forget host key</button>}
        </div>
      )}
      <div ref={host} data-terminal className={`bg-[#0b0d13] py-1 pl-4 pr-1 ${run.status === 'error' ? 'hidden' : tall ? 'h-[36rem]' : 'h-72'}`} />
    </article>
  )
}

// A live WebSocket session: traffic in order, with a box to send into it.
import { useEffect, useRef, useState } from 'react'
import type { RequestSpec } from '../../../../packages/contracts/http.ts'
import type { SocketRun } from './socket-run.ts'

export function SocketCard({ run, onSend, onClose, onReuse, onDebug, onDismiss }: {
  run: SocketRun
  onSend(data: string): Promise<boolean>
  onClose(): void
  onReuse(request: RequestSpec): void
  onDebug(): void
  onDismiss(): void
}) {
  const [text, setText] = useState('')
  const [folded, setFolded] = useState(false)
  const log = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const live = run.status === 'connecting' || run.status === 'open'

  // Stay at the newest message unless the reader has scrolled up.
  useEffect(() => {
    if (follow.current && log.current) log.current.scrollTop = log.current.scrollHeight
  }, [run.messages, folded])

  const send = () => {
    if (!text || run.status !== 'open') return
    follow.current = true
    void onSend(text).then((sent) => sent && setText(''))
  }

  const label = {
    connecting: 'Connecting',
    open: 'Connected',
    closed: `Closed ${run.closeCode ?? ''}`,
    error: 'Failed',
  }[run.status]
  const tone =
    run.status === 'open' ? 'bg-ok/15 text-ok'
    : run.status === 'error' || run.closeCode === 1006 ? 'bg-danger/15 text-danger'
    : 'bg-warn/15 text-warn'

  return (
    <article className="glass rise relative overflow-hidden" style={{ '--hue': run.hue } as React.CSSProperties}>
      <div className={`absolute inset-y-0 left-0 w-1 ${run.status === 'error' ? 'bg-danger' : 'bg-accent'}`} />
      <header className="flex items-center gap-2 py-1.5 pl-4 pr-2 text-xs text-muted">
        <span data-status className={`rounded-full px-2 font-semibold ${tone}`}>{label}</span>
        {run.environmentName && <span className="font-semibold text-text">{run.environmentName}</span>}
        <span>{new Date(run.startedAt).toLocaleTimeString()}</span>
        {run.protocol && <span>· {run.protocol}</span>}
        <span>· {run.messages.length + run.lost} message(s)</span>
        <span className="flex-1" />
        {live && <button className="btn" onClick={onClose}>■ Disconnect</button>}
        <button className="ghost text-accent" onClick={onDebug}>✦ Debug with AI</button>
        <button className="ghost" onClick={() => onReuse(run.request)}>Reuse</button>
        <button className="ghost" aria-expanded={!folded} onClick={() => setFolded(!folded)}>{folded ? 'Unfold' : 'Fold'}</button>
        {!live && <button className="ghost" title="Remove from stream" onClick={onDismiss}>✕</button>}
      </header>
      <div className="select-text truncate pb-2 pl-4 pr-3 font-mono text-xs" title={run.request.url}>
        <span className="mr-2 font-semibold text-accent">WS</span>{run.request.url}
      </div>

      {run.status === 'connecting' && <div className="h-0.5 overflow-hidden bg-line"><div className="sweep h-full w-1/4 bg-accent" /></div>}
      {run.error && <p role="alert" className="select-text border-t border-line py-2 pl-4 pr-3 text-danger">{run.error}</p>}
      {!folded && (run.messages.length > 0 || run.status === 'open' || run.status === 'closed') && (
        <div className="border-t border-line">
          <div
            ref={log}
            role="log"
            aria-label="Messages"
            className="max-h-72 select-text overflow-auto py-1 pl-4 pr-3 font-mono text-xs"
            onScroll={(e) => {
              const el = e.currentTarget
              follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 20
            }}
          >
            {run.lost > 0 && <p className="m-0 text-muted">{run.lost} message(s) not shown</p>}
            {run.messages.map((m, i) => (
              <div key={run.lost + i} data-message={m.direction} className="flex gap-2 py-0.5">
                <span className={m.direction === 'in' ? 'text-ok' : 'text-accent'} title={m.direction === 'in' ? 'Received' : 'Sent'}>{m.direction === 'in' ? '↓' : '↑'}</span>
                <span className="shrink-0 text-muted">{new Date(m.at).toLocaleTimeString()}</span>
                <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">
                  {m.kind === 'binary' && <span className="text-muted">binary {m.bytes} B · </span>}
                  {m.text}
                  {m.bytes > 16384 && <span className="text-muted"> … ({m.bytes} B)</span>}
                </span>
              </div>
            ))}
            {run.status === 'closed' && <p className="m-0 py-1 text-muted">Closed with code {run.closeCode}{run.closeReason ? `: ${run.closeReason}` : ''}</p>}
          </div>
          {run.status === 'open' && (
            <div className="flex items-end gap-2 border-t border-line py-2 pl-4 pr-3">
              <textarea
                aria-label="Message"
                rows={1}
                className="field flex-1 resize-y font-mono text-xs"
                placeholder="Message · Enter sends, Shift+Enter for a new line"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    send()
                  }
                }}
              />
              <button className="btn" disabled={!text} onClick={send}>Send ↑</button>
            </div>
          )}
        </div>
      )}
    </article>
  )
}

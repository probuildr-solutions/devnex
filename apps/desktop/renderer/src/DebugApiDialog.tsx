// Asking about an HTTP exchange: choose what goes, review it, send.
import { useState, type FormEvent } from 'react'
import type { AiPreview } from '../../../../packages/contracts/ai.ts'
import { api } from './api.ts'
import { AiReview } from './AskAiDialog.tsx'
import type { HttpRun } from './HttpRunCard.tsx'
import type { SocketRun } from './socket-run.ts'

export function DebugApiDialog({ run, onClose, onSetup, onSend }: {
  run: HttpRun | SocketRun
  onClose(): void
  onSetup(): void
  onSend(requestId: string, title: string, preview: AiPreview): void
}) {
  const [question, setQuestion] = useState('')
  const [includeBodies, setIncludeBodies] = useState(false)
  const [review, setReview] = useState<{ requestId: string; preview: AiPreview }>()
  const [error, setError] = useState<string>()

  const prepare = async (e: FormEvent) => {
    e.preventDefault()
    setError(undefined)
    const requestId = crypto.randomUUID()
    try {
      const preview = run.kind === 'ws'
        ? await api.prepareSocketAi({
            requestId, question, includeMessages: includeBodies, request: run.request, status: run.status, protocol: run.protocol,
            closeCode: run.closeCode, closeReason: run.closeReason, error: run.error, messages: run.messages, lost: run.lost,
          })
        : await api.prepareApiAi({
            requestId, question, includeBodies, request: run.request,
            ...(run.error && { error: run.error.slice(0, 4000) }),
            ...(run.response && {
              response: {
                status: run.response.status, statusText: run.response.statusText, headers: run.response.headers,
                body: run.response.body === null ? null : run.response.body.slice(0, 1_000_000),
                truncated: run.response.truncated, durationMs: run.response.durationMs, redirects: run.response.redirects,
              },
            }),
          })
      setReview({ requestId, preview })
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const title = question.trim() || `Debug ${run.kind === 'ws' ? 'WebSocket' : run.request.method} ${run.request.url}`

  return (
    <div className="fixed inset-0 z-20 grid place-items-center bg-black/50 backdrop-blur-sm" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div role="dialog" aria-label="Debug with AI" className="rise flex max-h-[85vh] w-[560px] flex-col gap-2 rounded-2xl border border-line bg-solid p-5 shadow-2xl">
        <h2 className="text-base font-semibold">✦ Debug with AI</h2>
        {!review ? (
          <form onSubmit={prepare} className="space-y-2">
            <p className="m-0 truncate font-mono text-xs">
              <span className="font-semibold text-accent">{run.kind === 'ws' ? 'WS' : run.request.method}</span> {run.request.url}
              {run.kind === 'http' && run.response && ` → ${run.response.status}`}
            </p>
            <textarea autoFocus className="field h-20 resize-none" aria-label="Question" placeholder="What did you expect? (optional)" value={question} onChange={(e) => setQuestion(e.target.value)} />
            <label className="flex gap-2">
              <input type="checkbox" checked={includeBodies} onChange={(e) => setIncludeBodies(e.target.checked)} />
              <span>{run.kind === 'ws' ? 'Include the last messages' : 'Include the request and response bodies'}</span>
            </label>
            <p className="m-0 text-xs text-muted">{run.kind === 'ws' ? 'URL, headers, state and message counts are sent. Credentials and secret variables are masked.' : 'Method, URL, status and headers are sent. Credentials and secret variables are masked.'}</p>
            <div className="flex gap-2">
              <button type="button" className="ghost" onClick={onSetup}>Provider…</button>
              <span className="flex-1" />
              <button type="button" className="btn" onClick={onClose}>Close</button>
              <button type="submit" className="btn btn-primary">Review</button>
            </div>
          </form>
        ) : (
          <AiReview preview={review.preview} onBack={() => setReview(undefined)} onSend={() => onSend(review.requestId, title, review.preview)} />
        )}
        {error && <p role="alert" className="text-danger">{error}</p>}
      </div>
    </div>
  )
}

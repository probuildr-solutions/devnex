// Continuing an AI answer: write the question, see everything that will be sent again, send.
import { useState, type FormEvent } from 'react'
import type { AiPreview } from '../../../../packages/contracts/ai.ts'
import { api } from './api.ts'
import type { AiRun } from './AiCard.tsx'
import { AiReview } from './AskAiDialog.tsx'

export function FollowUpDialog({ run, onClose, onSend }: {
  run: AiRun
  onClose(): void
  onSend(requestId: string, title: string, preview: AiPreview): void
}) {
  const [question, setQuestion] = useState('')
  const [review, setReview] = useState<{ requestId: string; preview: AiPreview }>()
  const [error, setError] = useState<string>()

  const prepare = async (e: FormEvent) => {
    e.preventDefault()
    setError(undefined)
    const requestId = crypto.randomUUID()
    try {
      setReview({ requestId, preview: await api.prepareFollowUpAi({ requestId, previousId: run.id, question }) })
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <div className="fixed inset-0 z-20 grid place-items-center bg-black/50 backdrop-blur-sm" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div role="dialog" aria-label="Follow-up question" className="rise flex max-h-[85vh] w-[560px] flex-col gap-2 rounded-2xl border border-line bg-solid p-5 shadow-2xl">
        <h2 className="text-base font-semibold">✦ Follow-up</h2>
        {!review ? (
          <form onSubmit={prepare} className="space-y-2">
            <p className="m-0 truncate text-xs text-muted">Continuing: {run.title}</p>
            <textarea autoFocus required className="field h-24 resize-none" aria-label="Question" placeholder="Ask about this answer" value={question} onChange={(e) => setQuestion(e.target.value)} />
            <p className="m-0 text-xs text-muted">The earlier request and answer are sent again with your question, and shown to you first.</p>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn" onClick={onClose}>Close</button>
              <button type="submit" className="btn btn-primary" disabled={!question.trim()}>Review</button>
            </div>
          </form>
        ) : (
          <AiReview preview={review.preview} onBack={() => setReview(undefined)} onSend={() => onSend(review.requestId, `↳ ${question.trim().slice(0, 80)}`, review.preview)} />
        )}
        {error && <p role="alert" className="text-danger">{error}</p>}
      </div>
    </div>
  )
}

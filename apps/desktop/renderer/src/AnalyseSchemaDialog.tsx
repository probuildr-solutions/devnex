// Reviewing the structure of a database: see what goes, then send it.
import { useState, type FormEvent } from 'react'
import type { AiPreview } from '../../../../packages/contracts/ai.ts'
import { api } from './api.ts'
import { AiReview } from './AskAiDialog.tsx'

export interface Analysing {
  engine: 'mysql' | 'postgresql'
  connectionId: string
  database: string
}

export function AnalyseSchemaDialog({ target, onClose, onSetup, onSend }: {
  target: Analysing
  onClose(): void
  onSetup(): void
  onSend(requestId: string, title: string, preview: AiPreview): void
}) {
  const [focus, setFocus] = useState('')
  const [review, setReview] = useState<{ requestId: string; preview: AiPreview }>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  const prepare = async (e: FormEvent) => {
    e.preventDefault()
    setError(undefined)
    setBusy(true)
    const requestId = crypto.randomUUID()
    const { engine, connectionId, database } = target
    try {
      setReview({ requestId, preview: await api.prepareSchemaAi({ requestId, engine, focus, schema: { connectionId, database } }) })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-20 grid place-items-center bg-black/50 backdrop-blur-sm" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div role="dialog" aria-label="Analyse schema" className="rise flex max-h-[85vh] w-[560px] flex-col gap-2 rounded-2xl border border-line bg-solid p-5 shadow-2xl">
        <h2 className="text-base font-semibold">✦ Analyse {target.database}</h2>
        {!review ? (
          <form onSubmit={prepare} className="space-y-2">
            <textarea autoFocus className="field h-20 resize-none" aria-label="Focus" placeholder="Anything to look at in particular? (optional)" value={focus} onChange={(e) => setFocus(e.target.value)} />
            <p className="m-0 text-xs text-muted">Sends table and column names, types, indexes, constraints and size estimates. Table contents are never sent.</p>
            <div className="flex gap-2">
              <button type="button" className="ghost" onClick={onSetup}>Provider…</button>
              <span className="flex-1" />
              <button type="button" className="btn" onClick={onClose}>Close</button>
              <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Reading schema…' : 'Review'}</button>
            </div>
          </form>
        ) : (
          <AiReview preview={review.preview} onBack={() => setReview(undefined)} onSend={() => onSend(review.requestId, `Analyse ${target.database}`, review.preview)} />
        )}
        {error && <p role="alert" className="text-danger">{error}</p>}
      </div>
    </div>
  )
}

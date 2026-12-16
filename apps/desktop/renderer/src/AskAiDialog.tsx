// Ask, review exactly what will be sent, then send.
import { useState, type FormEvent } from 'react'
import { AI_TASKS, type AiPrepareInput, type AiPreview } from '../../../../packages/contracts/ai.ts'
import { api } from './api.ts'

export type AiTask = keyof typeof AI_TASKS

export interface Asking {
  task: AiTask
  engine: 'mysql' | 'postgresql'
  sql: string
  error?: string
  schema?: { connectionId: string; database: string }
}

export function AskAiDialog({ asking, onClose, onSetup, onSend }: {
  asking: Asking
  onClose(): void
  onSetup(): void
  onSend(requestId: string, title: string, preview: AiPreview): void
}) {
  const [task, setTask] = useState(asking.task)
  const [question, setQuestion] = useState('')
  const [withSql, setWithSql] = useState(asking.task !== 'write')
  const [withSchema, setWithSchema] = useState(!!asking.schema)
  const [review, setReview] = useState<{ requestId: string; preview: AiPreview }>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  const prepare = async (e: FormEvent) => {
    e.preventDefault()
    setError(undefined)
    setBusy(true)
    const requestId = crypto.randomUUID()
    const input: AiPrepareInput = {
      requestId, task, engine: asking.engine, question,
      ...(withSql && { sql: asking.sql.slice(0, 20_000) }),
      ...(task === 'fix' && asking.error && { error: asking.error.slice(0, 4000) }),
      ...(withSchema && asking.schema && { schema: asking.schema }),
    }
    try {
      setReview({ requestId, preview: await api.prepareAi(input) })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const changeTask = (next: AiTask) => {
    setTask(next)
    setWithSql(next !== 'write')
  }

  return (
    <div className="fixed inset-0 z-20 grid place-items-center bg-black/50 backdrop-blur-sm" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div role="dialog" aria-label="Ask AI" className="rise flex max-h-[85vh] w-[560px] flex-col gap-2 rounded-2xl border border-line bg-solid p-5 shadow-2xl">
        <h2 className="text-base font-semibold">✦ Ask AI</h2>
        {!review ? (
          <form onSubmit={prepare} className="space-y-2">
            <select className="field" aria-label="Task" value={task} onChange={(e) => changeTask(e.target.value as AiTask)}>
              {Object.entries(AI_TASKS).filter(([id]) => id !== 'fix' || asking.error).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
            <textarea autoFocus required={task === 'write'} className="field h-24 resize-none" aria-label="Question" placeholder={task === 'write' ? 'What should the query return or do?' : 'Anything to add (optional)'} value={question} onChange={(e) => setQuestion(e.target.value)} />
            <label className="flex gap-2">
              <input type="checkbox" checked={withSql} onChange={(e) => setWithSql(e.target.checked)} />
              <span>Include the statement</span>
            </label>
            <label className="flex gap-2">
              <input type="checkbox" checked={withSchema} disabled={!asking.schema} onChange={(e) => setWithSchema(e.target.checked)} />
              <span>{asking.schema ? `Include table and column names of ${asking.schema.database}` : 'Choose a database in Atlas to include its structure'}</span>
            </label>
            <p className="m-0 text-xs text-muted">Table contents are never sent.</p>
            <div className="flex gap-2">
              <button type="button" className="ghost" onClick={onSetup}>Provider…</button>
              <span className="flex-1" />
              <button type="button" className="btn" onClick={onClose}>Close</button>
              <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Reading schema…' : 'Review'}</button>
            </div>
          </form>
        ) : (
          <AiReview preview={review.preview} onBack={() => setReview(undefined)} onSend={() => onSend(review.requestId, question.trim() || AI_TASKS[task], review.preview)} />
        )}
        {error && <p role="alert" className="text-danger">{error}</p>}
      </div>
    </div>
  )
}

/** What will leave the computer, shown before it does. */
export function AiReview({ preview, onBack, onSend }: { preview: AiPreview; onBack(): void; onSend(): void }) {
  return (
    <>
      <p className="m-0 text-xs">
        This goes to <strong>{preview.destination}</strong> (model {preview.model})
        {preview.tables > 0 && `, with the structure of ${preview.tables} table(s)`}
        {preview.omittedTables > 0 && <span className="text-warn">; {preview.omittedTables} left out to limit the size</span>}.
        It can contain data values that were not masked: check before sending.
      </p>
      <pre data-preview className="m-0 min-h-0 flex-1 select-text overflow-auto whitespace-pre-wrap break-all rounded-xl border border-line p-3 font-mono text-[11px]">{preview.message}</pre>
      <div className="flex justify-end gap-2">
        <button type="button" className="btn" onClick={onBack}>Back</button>
        <button autoFocus type="button" className="btn btn-primary" onClick={onSend}>Send</button>
      </div>
    </>
  )
}

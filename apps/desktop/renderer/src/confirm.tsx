// The app's own "are you sure?" box, in place of window.confirm.
import { useEffect, useState } from 'react'

interface Question {
  message: string
  action: string
  answer(yes: boolean): void
}

let ask: ((question: Question) => void) | undefined

export function confirmAction(message: string, action = 'Delete'): Promise<boolean> {
  return new Promise((answer) => (ask ? ask({ message, action, answer }) : answer(false)))
}

export function ConfirmHost() {
  const [question, setQuestion] = useState<Question>()
  useEffect(() => {
    ask = (next) => setQuestion((current) => { current?.answer(false); return next })
    return () => { ask = undefined }
  }, [])
  if (!question) return null
  const done = (yes: boolean) => { setQuestion(undefined); question.answer(yes) }
  return (
    <div className="fixed inset-0 z-30 grid place-items-center bg-black/50 backdrop-blur-sm" onKeyDown={(e) => e.key === 'Escape' && done(false)}>
      <div role="alertdialog" aria-label="Confirm" className="rise w-[440px] space-y-3 rounded-2xl border border-line bg-solid p-5 shadow-2xl">
        <p className="hud-label m-0 text-warn">Confirm</p>
        <p className="m-0 break-words text-[15px]">{question.message}</p>
        <div className="flex justify-end gap-2">
          <button type="button" autoFocus className="btn" onClick={() => done(false)}>Cancel</button>
          <button type="button" data-confirm className="btn btn-primary" onClick={() => done(true)}>{question.action}</button>
        </div>
      </div>
    </div>
  )
}

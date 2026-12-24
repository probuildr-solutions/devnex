import { confirmAction } from './confirm.tsx'
import { useEffect, useState, type FormEvent } from 'react'
import { AI_KINDS, type AiSettings } from '../../../../packages/contracts/ai.ts'
import { api } from './api.ts'

type Kind = AiSettings['kind']

export function AiSettingsDialog({ onClose, onSaved }: { onClose(): void; onSaved(): void }) {
  const [saved, setSaved] = useState<AiSettings | null>()
  const [kind, setKind] = useState<Kind>('anthropic')
  const [baseUrl, setBaseUrl] = useState<string>(AI_KINDS.anthropic.baseUrl)
  const [model, setModel] = useState<string>(AI_KINDS.anthropic.model)
  const [apiKey, setApiKey] = useState('')
  const [error, setError] = useState<string>()
  const fail = (e: Error) => setError(e.message)

  useEffect(() => {
    api.getAiSettings().then((s) => {
      setSaved(s)
      if (!s) return
      setKind(s.kind)
      setBaseUrl(s.baseUrl)
      setModel(s.model)
    }, fail)
  }, [])

  const choose = (next: Kind) => {
    setKind(next)
    setBaseUrl(AI_KINDS[next].baseUrl)
    setModel(AI_KINDS[next].model)
  }
  const keeps = saved?.hasKey && saved.kind === kind && saved.baseUrl === baseUrl.replace(/\/+$/, '')

  const save = (e: FormEvent) => {
    e.preventDefault()
    api.saveAiSettings({ kind, baseUrl, model, ...(apiKey && { apiKey }) }).then(onSaved, fail)
  }
  const remove = () => {
    void confirmAction('Remove the AI provider and its saved key?', 'Remove').then((yes) => { if (yes) api.deleteAiSettings().then(onSaved, fail) })
  }

  return (
    <div className="fixed inset-0 z-20 grid place-items-center bg-black/50 backdrop-blur-sm" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <form role="dialog" aria-label="AI provider" onSubmit={save} className="rise w-[440px] space-y-2 rounded-2xl border border-line bg-solid p-5 shadow-2xl">
        <h2 className="text-base font-semibold">AI provider</h2>
        <label className="block">
          <span className="text-muted">Provider</span>
          <select autoFocus className="field" aria-label="Provider" value={kind} onChange={(e) => choose(e.target.value as Kind)}>
            {Object.entries(AI_KINDS).map(([id, k]) => <option key={id} value={id}>{k.label}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="text-muted">Address</span>
          <input required className="field" aria-label="Address" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
        </label>
        <label className="block">
          <span className="text-muted">Model</span>
          <input required className="field" aria-label="Model" value={model} onChange={(e) => setModel(e.target.value)} />
        </label>
        <label className="block">
          <span className="text-muted">API key</span>
          <input className="field" aria-label="API key" type="password" autoComplete="off" placeholder={keeps ? 'Saved. Leave empty to keep it' : 'Not needed by some local models'} value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
        </label>
        <p className="m-0 text-xs text-muted">The key is kept in the operating system’s credential store. Requests are billed by your provider.</p>
        {error && <p role="alert" className="text-danger">{error}</p>}
        <div className="flex gap-2">
          {saved && <button type="button" className="btn text-danger" onClick={remove}>Remove</button>}
          <span className="flex-1" />
          <button type="button" className="btn" onClick={onClose}>Close</button>
          <button type="submit" className="btn btn-primary">Save</button>
        </div>
      </form>
    </div>
  )
}

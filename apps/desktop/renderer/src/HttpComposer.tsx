import { useState } from 'react'
import { parse } from '../../../../packages/core/assertions.ts'
import { METHODS } from '../../../../packages/contracts/http.ts'
import type { HttpDraft } from './http-draft.ts'

const TABS = ['headers', 'body', 'auth', 'checks', 'options'] as const

export function HttpComposer({ draft, socket, busy, environment, onChange, onImport, onSend, onSave, onHistory, onCopy }: {
  draft: HttpDraft
  /** A ws:// or wss:// URL: connect rather than send. */
  socket: boolean
  busy: boolean
  environment?: string
  onChange(change: Partial<HttpDraft>): void
  /** Called with a pasted curl command instead of changing the URL. */
  onImport(command: string): void
  onSend(): void
  onSave(): void
  onHistory(): void
  onCopy(): void
}) {
  const [tab, setTab] = useState<(typeof TABS)[number]>()
  const [naming, setNaming] = useState(false)
  const headerCount = draft.headers.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#')).length
  const checks = parse(draft.checks)
  const badge = {
    headers: headerCount || '', options: '',
    checks: checks.assertions.length || '',
    body: draft.bodyType === 'none' ? '' : draft.bodyType,
    auth: draft.auth === 'none' ? '' : draft.auth,
  }
  const submit = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      onSend()
    }
  }

  return (
    <div onKeyDown={submit}>
      <div className="flex items-center gap-2 px-3 pt-3">
        {socket ? (
          <span className="field w-28 font-semibold text-accent" title="WebSocket">WS</span>
        ) : (
          <select aria-label="Method" className="field w-28 font-semibold text-accent" value={draft.method} onChange={(e) => onChange({ method: e.target.value as HttpDraft['method'] })}>
            {METHODS.map((m) => <option key={m}>{m}</option>)}
          </select>
        )}
        <input
          aria-label="URL"
          className="field flex-1 font-mono"
          placeholder="https://api.example.com/users, wss://…, {{base}}/users or paste a curl command"
          spellCheck={false}
          value={draft.url}
          onChange={(e) => (/^\s*(\$\s+)?curl\s/.test(e.target.value) ? onImport(e.target.value) : onChange({ url: e.target.value }))}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) onSend() }}
        />
        <button className="btn btn-primary" disabled={busy || !draft.url.trim()} onClick={onSend}>{socket ? 'Connect' : 'Send ↑'}</button>
      </div>

      {tab && (
        <div className="px-3 pt-2">
          {tab === 'headers' && (
            <textarea aria-label="Headers" className="field h-28 resize-y font-mono text-xs" spellCheck={false} placeholder={'Accept: application/json\n# lines starting with # are not sent'} value={draft.headers} onChange={(e) => onChange({ headers: e.target.value })} />
          )}
          {tab === 'body' && !socket && (
            <div className="space-y-1">
              <select aria-label="Body type" className="field w-48" value={draft.bodyType} onChange={(e) => onChange({ bodyType: e.target.value as HttpDraft['bodyType'] })}>
                <option value="none">No body</option>
                <option value="json">JSON</option>
                <option value="text">Text</option>
                <option value="form">Form (urlencoded)</option>
              </select>
              {draft.bodyType !== 'none' && (
                <textarea aria-label="Body" className="field h-36 resize-y font-mono text-xs" spellCheck={false} placeholder={draft.bodyType === 'form' ? 'name=Ada&role=admin' : '{\n  "name": "Ada"\n}'} value={draft.body} onChange={(e) => onChange({ body: e.target.value })} />
              )}
            </div>
          )}
          {tab === 'auth' && (
            <div className="flex flex-wrap gap-2">
              <select aria-label="Authentication" className="field w-40" value={draft.auth} onChange={(e) => onChange({ auth: e.target.value as HttpDraft['auth'] })}>
                <option value="none">No auth</option>
                <option value="bearer">Bearer token</option>
                <option value="basic">Basic</option>
                <option value="apikey">API key</option>
              </select>
              {draft.auth === 'bearer' && <input aria-label="Token" className="field flex-1 font-mono" placeholder="{{token}}" value={draft.token} onChange={(e) => onChange({ token: e.target.value })} />}
              {draft.auth === 'basic' && (
                <>
                  <input aria-label="Username" className="field w-48" placeholder="Username" value={draft.username} onChange={(e) => onChange({ username: e.target.value })} />
                  <input aria-label="Password" className="field w-48" type="password" placeholder="Password or {{variable}}" value={draft.password} onChange={(e) => onChange({ password: e.target.value })} />
                </>
              )}
              {draft.auth === 'apikey' && (
                <>
                  <input aria-label="Key name" className="field w-40 font-mono" placeholder="X-API-Key" value={draft.keyName} onChange={(e) => onChange({ keyName: e.target.value })} />
                  <input aria-label="Key value" className="field flex-1 font-mono" type="password" placeholder="{{apiKey}}" value={draft.keyValue} onChange={(e) => onChange({ keyValue: e.target.value })} />
                  <select aria-label="Send key in" className="field w-28" value={draft.keyIn} onChange={(e) => onChange({ keyIn: e.target.value as 'header' | 'query' })}>
                    <option value="header">Header</option>
                    <option value="query">Query</option>
                  </select>
                </>
              )}
              <p className="m-0 w-full text-xs text-muted">Saved requests and history keep <code>{'{{variables}}'}</code> but blank typed-in secrets.</p>
            </div>
          )}
          {tab === 'checks' && !socket && (
            <div className="space-y-1">
              <textarea aria-label="Checks" className="field h-28 resize-y font-mono text-xs" spellCheck={false} placeholder={'status == 200\nheader content-type contains json\njson $.items[0].id exists\nbody contains ok\ntime < 500'} value={draft.checks} onChange={(e) => onChange({ checks: e.target.value })} />
              {checks.errors.map((e) => <p key={e} role="alert" className="m-0 text-xs text-danger">{e}</p>)}
              <p className="m-0 text-xs text-muted">One check per line, run on each response. Operators: == != contains matches exists missing &lt; &gt;</p>
            </div>
          )}
          {tab === 'options' && (
            <div className="flex gap-4">
              {!socket && <label className="flex items-center gap-2"><input type="checkbox" checked={draft.followRedirects} onChange={(e) => onChange({ followRedirects: e.target.checked })} />Follow redirects</label>}
              <label className="flex items-center gap-2"><input type="checkbox" checked={draft.verifyTls} onChange={(e) => onChange({ verifyTls: e.target.checked })} />Verify TLS certificates</label>
            </div>
          )}
        </div>
      )}

      {naming && (
        <form className="flex gap-2 px-3 pt-2" aria-label="Save request" onSubmit={(e) => { e.preventDefault(); setNaming(false); onSave() }}>
          <input autoFocus required className="field flex-1" aria-label="Request name" placeholder="Request name" value={draft.name} onChange={(e) => onChange({ name: e.target.value })} />
          <input className="field w-56" aria-label="Collection" placeholder="Collection (optional)" value={draft.collection} onChange={(e) => onChange({ collection: e.target.value })} />
          <button type="submit" className="btn">Keep</button>
          <button type="button" className="ghost" onClick={() => setNaming(false)}>Cancel</button>
        </form>
      )}

      <div className="flex items-center gap-1 px-3 py-2">
        {TABS.filter((t) => !socket || t !== 'body').map((t) => (
          <button key={t} className={`ghost capitalize ${tab === t ? 'bg-raised text-text' : ''}`} aria-expanded={tab === t} onClick={() => setTab(tab === t ? undefined : t)}>
            {t} {badge[t] && <span className="text-accent">{badge[t]}</span>}
          </button>
        ))}
        <span className="flex-1 truncate text-right text-xs text-muted">{environment ? `Environment: ${environment}` : 'No environment'}</span>
        <button className="ghost" disabled={!draft.url.trim() || socket} title="Copy the request as a curl command" onClick={onCopy}>cURL</button>
        <button className="ghost" onClick={onHistory}>History</button>
        <button className="ghost" disabled={!draft.url.trim()} onClick={() => setNaming(true)}>Save</button>
      </div>
    </div>
  )
}

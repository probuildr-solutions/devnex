import { useEffect, useState, type FormEvent } from 'react'
import type { Engine, Profile, ProfileInput } from '../../../../packages/contracts/ipc.ts'
import { api } from './api.ts'
import type { Server } from '../../../../packages/contracts/ssh.ts'
import { ENGINES } from './engines.ts'

const blank: ProfileInput = {
  name: '', engine: 'mysql', host: '127.0.0.1', port: 3306, user: 'root', database: '', tls: 'preferred', allowPublicKeyRetrieval: false,
}

export function ConnectionDialog({ profile, onClose, onSaved }: { profile?: Profile; onClose(): void; onSaved(): void }) {
  const [form, setForm] = useState<ProfileInput>(profile ?? blank)
  const [status, setStatus] = useState<{ text: string; bad?: boolean }>()
  const [busy, setBusy] = useState(false)
  const [servers, setServers] = useState<Server[]>([])
  useEffect(() => void api.listServers().then(setServers, () => {}), [])
  const set = (patch: Partial<ProfileInput>) => setForm((f) => ({ ...f, ...patch }))

  // Swap in the other engine's defaults, but keep anything the user changed.
  const switchEngine = (engine: Engine) =>
    setForm((f) => {
      const from = ENGINES[f.engine ?? 'mysql']
      const to = ENGINES[engine]
      return {
        ...f, engine,
        port: f.port === from.port ? to.port : f.port,
        user: f.user === from.user ? to.user : f.user,
      }
    })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const act = async (work: () => Promise<void>) => {
    setBusy(true)
    setStatus(undefined)
    try {
      await work()
    } catch (error) {
      setStatus({ text: (error as Error).message, bad: true })
    } finally {
      setBusy(false)
    }
  }

  const test = () =>
    act(async () => {
      const r = await api.testProfile(form)
      setStatus({ text: `Connected to ${r.serverVersion} ${r.secure ? 'over TLS' : 'without TLS'}` })
    })

  const save = (e: FormEvent) => {
    e.preventDefault()
    void act(async () => {
      await api.saveProfile(form)
      onSaved()
    })
  }

  const text = (label: string, key: 'name' | 'host' | 'user' | 'database', required = true) => (
    <label className="block">
      <span className="text-muted">{label}</span>
      <input className="field" required={required} value={form[key] ?? ''} autoFocus={key === 'name'} onChange={(e) => set({ [key]: e.target.value })} />
    </label>
  )

  return (
    <div className="fixed inset-0 z-20 grid place-items-center bg-black/50 backdrop-blur-sm">
      <form onSubmit={save} role="dialog" aria-label="Database connection" className="rise w-[420px] space-y-2 rounded-2xl border border-line bg-solid p-5 shadow-2xl">
        <h2 className="text-base font-semibold">{profile ? 'Edit' : 'New'} connection</h2>
        <label className="block">
          <span className="text-muted">Database type</span>
          <select className="field" value={form.engine} onChange={(e) => switchEngine(e.target.value as Engine)}>
            {Object.entries(ENGINES).map(([key, engine]) => <option key={key} value={key}>{engine.label}</option>)}
          </select>
        </label>
        {text('Name', 'name')}
        <label className="block">
          <span className="text-muted">Connect through SSH</span>
          <select className="field" aria-label="Connect through SSH" value={form.tunnel ?? ''} onChange={(e) => set({ tunnel: e.target.value || undefined })}>
            <option value="">Directly</option>
            {servers.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.host})</option>)}
          </select>
        </label>
        {form.tunnel && <p className="m-0 text-xs text-muted">Host and port are as the SSH server sees them: 127.0.0.1 means the SSH server itself.</p>}
        <div className="grid grid-cols-[1fr_96px] gap-2">
          {text('Host', 'host')}
          <label className="block">
            <span className="text-muted">Port</span>
            <input className="field" type="number" min={1} max={65535} required value={form.port} onChange={(e) => set({ port: Number(e.target.value) })} />
          </label>
        </div>
        {text('User', 'user')}
        <label className="block">
          <span className="text-muted">Password</span>
          <input className="field" type="password" placeholder={profile ? 'Leave empty to keep the saved password' : ''} onChange={(e) => set({ password: e.target.value || undefined })} />
        </label>
        {text(form.engine === 'postgresql' ? 'Database (default: postgres)' : 'Default database (optional)', 'database', false)}
        <label className="block">
          <span className="text-muted">TLS</span>
          <select className="field" value={form.tls} onChange={(e) => set({ tls: e.target.value as ProfileInput['tls'] })}>
            <option value="preferred">Preferred (no certificate check)</option>
            <option value="required">Required (no certificate check)</option>
            <option value="verify">Verify certificate and host name</option>
            <option value="disabled">Disabled</option>
          </select>
        </label>
        {form.engine !== 'postgresql' && (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={form.allowPublicKeyRetrieval} onChange={(e) => set({ allowPublicKeyRetrieval: e.target.checked })} />
            Allow public key retrieval (trusted networks only)
          </label>
        )}
        {status && <p role="status" className={status.bad ? 'text-danger' : 'text-ok'}>{status.text}</p>}
        <div className="flex gap-2 pt-1">
          <button type="button" className="btn" disabled={busy} onClick={test}>Test</button>
          <span className="flex-1" />
          <button type="button" className="btn" onClick={onClose}>Close</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>Save</button>
        </div>
      </form>
    </div>
  )
}

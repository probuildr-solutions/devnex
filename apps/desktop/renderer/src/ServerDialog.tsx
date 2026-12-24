import { confirmAction } from './confirm.tsx'
import { useState, type FormEvent } from 'react'
import type { Server, ServerInput } from '../../../../packages/contracts/ssh.ts'
import { api } from './api.ts'

export function ServerDialog({ server, onClose, onSaved }: { server?: Server; onClose(): void; onSaved(): void }) {
  const [form, setForm] = useState<ServerInput>({
    id: server?.id, name: server?.name ?? '', host: server?.host ?? '', port: server?.port ?? 22,
    username: server?.username ?? '', auth: server?.auth ?? 'password', keyPath: server?.keyPath,
  })
  const [secret, setSecret] = useState('')
  const [error, setError] = useState<string>()
  const change = (patch: Partial<ServerInput>) => setForm((f) => ({ ...f, ...patch }))
  const fail = (e: Error) => setError(e.message)

  const save = (e: FormEvent) => {
    e.preventDefault()
    api.saveServer({ ...form, secret: secret || undefined }).then(onSaved, fail)
  }
  const remove = async () => {
    if (!server || !(await confirmAction(`Delete the server "${server.name}"?`))) return
    api.deleteServer(server.id).then(onSaved, fail)
  }

  return (
    <div className="fixed inset-0 z-20 grid place-items-center bg-black/50 backdrop-blur-sm" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <form onSubmit={save} role="dialog" aria-label="Server" className="rise w-[460px] space-y-2 rounded-2xl border border-line bg-solid p-5 shadow-2xl">
        <h2 className="text-base font-semibold">{server ? 'Edit' : 'New'} SSH server</h2>
        <input autoFocus required className="field" aria-label="Server name" placeholder="Name" value={form.name} onChange={(e) => change({ name: e.target.value })} />
        <div className="flex gap-2">
          <input required className="field flex-1" aria-label="Host" placeholder="Host" value={form.host} onChange={(e) => change({ host: e.target.value })} />
          <input required className="field w-24" aria-label="Port" type="number" min={1} max={65535} value={form.port} onChange={(e) => change({ port: Number(e.target.value) })} />
        </div>
        <input required className="field" aria-label="Username" placeholder="Username" value={form.username} onChange={(e) => change({ username: e.target.value })} />
        <select className="field" aria-label="Sign in with" value={form.auth} onChange={(e) => change({ auth: e.target.value as ServerInput['auth'] })}>
          <option value="password">Password</option>
          <option value="key">Private key</option>
        </select>
        {form.auth === 'key' && (
          <div className="flex gap-2">
            <input readOnly required className="field flex-1 font-mono" aria-label="Key file" placeholder="No key chosen" value={form.keyPath ?? ''} />
            <button type="button" className="btn" onClick={() => api.chooseKeyFile().then((keyPath) => keyPath && change({ keyPath }), fail)}>Choose…</button>
          </div>
        )}
        <input className="field" type="password" aria-label="Secret" placeholder={server?.hasSecret ? 'Leave empty to keep the saved one' : form.auth === 'key' ? 'Passphrase, if the key has one' : 'Password'} value={secret} onChange={(e) => setSecret(e.target.value)} />
        <p className="m-0 text-xs text-muted">Saved in the operating system's credential store.</p>
        {error && <p role="alert" className="text-danger">{error}</p>}
        <div className="flex gap-2 pt-1">
          {server && <button type="button" className="ghost text-danger" onClick={remove}>Delete</button>}
          {server && <button type="button" className="ghost" onClick={() => api.forgetHostKey(server.id).then(onClose, fail)}>Forget host key</button>}
          <span className="flex-1" />
          <button type="button" className="btn" onClick={onClose}>Close</button>
          <button type="submit" className="btn btn-primary">Save</button>
        </div>
      </form>
    </div>
  )
}

import { confirmAction } from './confirm.tsx'
import { useState, type FormEvent } from 'react'
import type { Server, Tunnel, TunnelInput } from '../../../../packages/contracts/ssh.ts'
import { api } from './api.ts'
import { describeTunnel } from './TunnelCard.tsx'

interface Form {
  id?: string
  name: string
  serverId: string
  kind: Tunnel['kind']
  listenPort: number
  targetHost: string
  targetPort: number
}

const toForm = (t: Tunnel): Form => ({ targetHost: '127.0.0.1', targetPort: 80, ...t })

export function TunnelDialog({ servers, tunnels, onStart, onChanged, onClose }: {
  servers: Server[]
  tunnels: Tunnel[]
  onStart(tunnel: Tunnel): void
  onChanged(): void
  onClose(): void
}) {
  const [form, setForm] = useState<Form>()
  const [error, setError] = useState<string>()
  const change = (patch: Partial<Form>) => setForm((f) => ({ ...f!, ...patch }))
  const fail = (e: Error) => setError(e.message)
  const serverName = (id: string) => servers.find((s) => s.id === id)?.name ?? 'unknown server'
  const create = () =>
    setForm({ name: '', serverId: servers[0]!.id, kind: 'local', listenPort: 0, targetHost: '127.0.0.1', targetPort: 80 })

  const save = (e: FormEvent) => {
    e.preventDefault()
    const { targetHost, targetPort, kind, ...rest } = form!
    const input: TunnelInput = kind === 'dynamic' ? { ...rest, kind } : { ...rest, kind, targetHost, targetPort }
    api.saveTunnel(input).then(() => {
      setForm(undefined)
      setError(undefined)
      onChanged()
    }, fail)
  }
  const remove = (t: Tunnel) => {
    void confirmAction(`Delete the tunnel "${t.name}"?`).then((yes) => { if (yes) api.deleteTunnel(t.id).then(onChanged, fail) })
  }

  return (
    <div className="fixed inset-0 z-20 grid place-items-center bg-black/50 backdrop-blur-sm" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div role="dialog" aria-label="Tunnels" className="rise w-[520px] space-y-2 rounded-2xl border border-line bg-solid p-5 shadow-2xl">
        <h2 className="text-base font-semibold">SSH tunnels</h2>
        {!servers.length && <p className="text-muted">Add an SSH server first.</p>}
        {!form && (
          <>
            {tunnels.map((t) => (
              <div key={t.id} data-tunnel={t.name} className="flex items-center gap-2 rounded-xl border border-line px-3 py-1.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate">{t.name}</div>
                  <div className="truncate font-mono text-[11px] text-muted">
                    {describeTunnel(t.kind, t.listenPort, t.kind === 'dynamic' ? '' : `${t.targetHost}:${t.targetPort}`, serverName(t.serverId))}
                  </div>
                </div>
                <button className="btn" onClick={() => onStart(t)}>Start</button>
                <button className="ghost px-2" title={`Edit ${t.name}`} onClick={() => setForm(toForm(t))}>✎</button>
                <button className="ghost px-2" title={`Delete ${t.name}`} onClick={() => remove(t)}>✕</button>
              </div>
            ))}
            <div className="flex gap-2 pt-1">
              <button className="ghost border border-dashed border-line" disabled={!servers.length} onClick={create}>+ Tunnel</button>
              <span className="flex-1" />
              <button className="btn" onClick={onClose}>Close</button>
            </div>
          </>
        )}
        {form && (
          <form onSubmit={save} className="space-y-2">
            <input autoFocus required className="field" aria-label="Tunnel name" placeholder="Name" value={form.name} onChange={(e) => change({ name: e.target.value })} />
            <div className="flex gap-2">
              <select className="field flex-1" aria-label="SSH server" value={form.serverId} onChange={(e) => change({ serverId: e.target.value })}>
                {servers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <select className="field flex-1" aria-label="Forwarding type" value={form.kind} onChange={(e) => change({ kind: e.target.value as Form['kind'] })}>
                <option value="local">Local: reach something beyond the server</option>
                <option value="remote">Remote: let the server reach me</option>
                <option value="dynamic">Dynamic: SOCKS5 proxy</option>
              </select>
            </div>
            <label className="block">
              <span className="text-muted">{form.kind === 'remote' ? 'Port on the server' : 'Port on this computer'} (0 picks one)</span>
              <input required className="field" aria-label="Listen port" type="number" min={0} max={65535} value={form.listenPort} onChange={(e) => change({ listenPort: Number(e.target.value) })} />
            </label>
            {form.kind !== 'dynamic' && (
              <div className="flex gap-2">
                <label className="block flex-1">
                  <span className="text-muted">Target host, as seen from {form.kind === 'remote' ? 'this computer' : 'the server'}</span>
                  <input required className="field" aria-label="Target host" value={form.targetHost} onChange={(e) => change({ targetHost: e.target.value })} />
                </label>
                <label className="block w-28">
                  <span className="text-muted">Port</span>
                  <input required className="field" aria-label="Target port" type="number" min={1} max={65535} value={form.targetPort} onChange={(e) => change({ targetPort: Number(e.target.value) })} />
                </label>
              </div>
            )}
            {form.kind !== 'remote' && <p className="m-0 text-xs text-muted">Listens on 127.0.0.1 only. Other programs on this computer can use it while it runs.</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className="btn" onClick={() => setForm(undefined)}>Back</button>
              <button type="submit" className="btn btn-primary">Save</button>
            </div>
          </form>
        )}
        {error && <p role="alert" className="text-danger">{error}</p>}
      </div>
    </div>
  )
}

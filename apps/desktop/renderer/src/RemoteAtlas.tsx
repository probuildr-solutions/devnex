// The files of the active session, over SFTP, with transfers underneath.
import { confirmAction } from './confirm.tsx'
import { useCallback, useEffect, useState } from 'react'
import type { Listing, RemoteEntry, Transfer } from '../../../../packages/contracts/ssh.ts'
import { api } from './api.ts'

const size = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`
const join = (dir: string, name: string) => `${dir.replace(/\/$/, '')}/${name}`
const parent = (path: string) => path.replace(/\/[^/]+\/?$/, '') || '/'

export function RemoteAtlas({ sessionId, title, transfers, onClear }: {
  sessionId?: string
  title?: string
  transfers: Transfer[]
  onClear(): void
}) {
  const [listing, setListing] = useState<Listing>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [menu, setMenu] = useState<string>()
  const [folder, setFolder] = useState<string>()

  const load = useCallback((path: string) => {
    if (!sessionId) return
    setBusy(true)
    api.listDirectory({ sessionId, path }).then(
      (next) => {
        setListing(next)
        setError(undefined)
        setBusy(false)
        setMenu(undefined)
      },
      (e: Error) => {
        setError(e.message)
        setBusy(false)
      },
    )
  }, [sessionId])

  useEffect(() => {
    setListing(undefined)
    setError(undefined)
    load('.')
  }, [load])

  // Show newly uploaded files once their transfer finishes.
  const uploaded = transfers.filter((t) => t.sessionId === sessionId && t.direction === 'upload' && t.state === 'done').length
  const here = listing?.path
  useEffect(() => {
    if (uploaded && here) load(here)
  }, [uploaded])

  const act = (work: Promise<void>) => work.then(() => here && load(here), (e: Error) => setError(e.message))
  const entries = [...(listing?.entries ?? [])].sort(
    (a, b) => Number(b.kind === 'directory') - Number(a.kind === 'directory') || a.name.localeCompare(b.name),
  )

  const details = (entry: RemoteEntry, path: string) => (
    <form
      className="space-y-1 border-t border-line p-2"
      onSubmit={(e) => {
        e.preventDefault()
        const data = new FormData(e.currentTarget)
        const name = String(data.get('name'))
        const mode = parseInt(String(data.get('mode')), 8)
        const to = join(here!, name)
        act((async () => {
          if (mode !== (entry.mode & 0o7777)) await api.chmodRemote({ sessionId: sessionId!, path, mode })
          if (name !== entry.name) await api.renameRemote({ sessionId: sessionId!, from: path, to })
        })())
      }}
    >
      <div className="flex gap-1">
        <input name="name" required className="field flex-1" aria-label="New name" defaultValue={entry.name} />
        <input name="mode" required className="field w-16 font-mono" aria-label="Permissions" pattern="[0-7]{3,4}" title="Permissions in octal, for example 644" defaultValue={(entry.mode & 0o7777).toString(8).padStart(3, '0')} />
      </div>
      <div className="flex gap-1">
        <button
          type="button"
          className="ghost text-danger"
          onClick={async () => (await confirmAction(`Delete ${path} on the server?`)) && act(api.removeRemote({ sessionId: sessionId!, path, directory: entry.kind === 'directory' }))}
        >
          Delete
        </button>
        <span className="flex-1" />
        <button type="submit" className="btn">Apply</button>
      </div>
    </form>
  )

  return (
    <aside className="glass rise flex w-(--atlas,18rem) shrink-0 flex-col gap-2 overflow-hidden p-3" aria-label="Remote files">
      <h2 className="m-0 text-sm font-semibold">Atlas {title && <span className="font-normal text-muted">· {title}</span>}</h2>
      {!sessionId && <p className="text-muted">Connect to a server to browse its files.</p>}
      {sessionId && (
        <>
          <div className="flex items-center gap-1">
            <button className="ghost px-2" title="Parent directory" disabled={!here || here === '/'} onClick={() => load(parent(here!))}>↑</button>
            <span data-path className="min-w-0 flex-1 truncate font-mono text-xs" title={here}>{here ?? '…'}</span>
            <button className="ghost px-2" title="Refresh" disabled={!here} onClick={() => load(here!)}>⟳</button>
          </div>
          <div className="flex gap-1">
            <button className="btn flex-1" disabled={!here} onClick={() => api.uploadFiles({ sessionId, path: here! }).catch((e: Error) => setError(e.message))}>Upload…</button>
            <button className="btn flex-1" disabled={!here} onClick={() => setFolder('')}>New folder</button>
          </div>
          {folder !== undefined && (
            <form
              className="flex gap-1"
              onSubmit={(e) => {
                e.preventDefault()
                setFolder(undefined)
                act(api.makeDirectory({ sessionId, path: join(here!, folder) }))
              }}
            >
              <input autoFocus required className="field flex-1" aria-label="Folder name" value={folder} onChange={(e) => setFolder(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setFolder(undefined)} />
              <button type="submit" className="btn">Create</button>
            </form>
          )}
          {error && <p role="alert" className="m-0 select-text text-xs text-danger">{error}</p>}
          <div className={`fade-y min-h-0 flex-1 space-y-0.5 overflow-auto ${busy ? 'opacity-60' : ''}`}>
            {entries.map((entry) => {
              const path = join(here!, entry.name)
              const open = entry.kind === 'directory' || entry.kind === 'link'
              return (
                <div key={entry.name} data-entry={entry.name} className="rounded-xl border border-line">
                  <div className="flex items-center">
                    <button className="row min-w-0 flex-1 py-1 hover:bg-transparent" title={open ? `Open ${entry.name}` : `Download ${entry.name}`} onClick={() => (open ? load(path) : void api.downloadFile({ sessionId, path }).catch((e: Error) => setError(e.message)))}>
                      <span className="w-4 shrink-0 text-accent">{entry.kind === 'directory' ? '▸' : entry.kind === 'link' ? '↪' : '↓'}</span>
                      <span className="truncate">{entry.name}</span>
                      {entry.kind === 'file' && <span className="ml-auto shrink-0 text-[10px] text-muted">{size(entry.size)}</span>}
                    </button>
                    <button className="ghost mr-1 px-2" title={`Options for ${entry.name}`} aria-expanded={menu === entry.name} onClick={() => setMenu(menu === entry.name ? undefined : entry.name)}>⋯</button>
                  </div>
                  {menu === entry.name && details(entry, path)}
                </div>
              )
            })}
            {listing && !entries.length && <p className="text-muted">This directory is empty.</p>}
          </div>
        </>
      )}
      {transfers.length > 0 && (
        <section aria-label="Transfers" className="max-h-40 space-y-1 overflow-auto border-t border-line pt-2 text-xs">
          <div className="flex items-center">
            <h3 className="m-0 flex-1 text-[11px] uppercase tracking-wide text-muted">Transfers</h3>
            <button className="ghost" onClick={onClear}>Clear finished</button>
          </div>
          {transfers.map((t) => (
            <div key={t.id} data-transfer={t.state}>
              <div className="flex items-center gap-1">
                <span>{t.direction === 'upload' ? '↑' : '↓'}</span>
                <span className="min-w-0 flex-1 truncate" title={t.error ?? t.name}>{t.name}</span>
                <span className={t.state === 'error' ? 'text-danger' : 'text-muted'}>{t.state === 'running' ? `${size(t.done)} / ${size(t.total)}` : t.state}</span>
                {t.state === 'running' && <button className="ghost px-1" title="Cancel transfer" onClick={() => void api.cancelTransfer(t.id)}>✕</button>}
              </div>
              {t.state === 'running' && <div className="h-0.5 bg-line"><div className="h-full bg-accent" style={{ width: `${t.total ? (t.done / t.total) * 100 : 0}%` }} /></div>}
              {t.error && t.state === 'error' && <p className="m-0 text-danger">{t.error}</p>}
            </div>
          ))}
        </section>
      )}
    </aside>
  )
}

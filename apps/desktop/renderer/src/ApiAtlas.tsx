// Saved requests, grouped by collection.
import { useState } from 'react'
import type { SavedRequest } from '../../../../packages/contracts/http.ts'

export function ApiAtlas({ requests, activeId, onOpen, onDelete, onImport, onExport, onNew, unsaved, onResume, onDiscard, onRun }: {
  onRun(collection: string): void
  onNew(): void
  unsaved: { id: string; draft: { method: string; url: string } }[]
  onResume(id: string): void
  onDiscard(id: string): void
  onImport(): void
  onExport(collection: string): void
  requests: SavedRequest[]
  activeId?: string
  onOpen(saved: SavedRequest): void
  onDelete(saved: SavedRequest): void
}) {
  const [filter, setFilter] = useState('')
  const shown = requests
    .filter((r) => `${r.collection} ${r.name} ${r.request.url}`.toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => a.collection.localeCompare(b.collection) || a.name.localeCompare(b.name))
  const collections = [...new Set(shown.map((r) => r.collection))]

  return (
    <aside className="glass rise flex w-(--atlas,18rem) shrink-0 flex-col gap-2 overflow-hidden p-3" aria-label="Saved requests">
      <div className="flex items-center">
        <h2 className="m-0 flex-1 text-sm font-semibold">Atlas</h2>
        <button className="ghost" title="Import a Postman collection, an OpenAPI file or a HAR recording" onClick={onImport}>Import…</button>
      </div>
      <button className="btn" title="Start a blank request with its own calls" onClick={onNew}>+ New request</button>
      <input className="field" placeholder="Find a request" value={filter} onChange={(e) => setFilter(e.target.value)} />
      <div className="fade-y min-h-0 flex-1 space-y-2 overflow-auto">
        {unsaved.length > 0 && (
          <section className="space-y-1" aria-label="Not saved">
            <h3 className="m-0 text-[11px] uppercase tracking-wide text-warn">Not saved</h3>
            {unsaved.map((u) => (
              <div key={u.id} className="flex items-center rounded-xl border border-dashed border-line">
                <button data-unsaved className="row min-w-0 flex-1 py-1.5 hover:bg-transparent" title={u.draft.url} onClick={() => onResume(u.id)}>
                  <span className="w-11 shrink-0 text-[10px] font-semibold text-accent">{u.draft.method}</span>
                  <span className="truncate">{u.draft.url}</span>
                </button>
                <button className="ghost mr-1" title="Discard this request" onClick={() => onDiscard(u.id)}>✕</button>
              </div>
            ))}
          </section>
        )}
        {!requests.length && <p className="text-muted">Save a request from the composer and it lands here.</p>}
        {collections.map((collection) => (
          <section key={collection} className="space-y-1">
            <div className="flex items-center">
              <h3 className="m-0 min-w-0 flex-1 truncate text-[11px] uppercase tracking-wide text-muted">{collection || 'Unfiled'}</h3>
              <button className="ghost text-xs" title={`Run ${collection || 'Unfiled'}`} onClick={() => onRun(collection)}>▶</button>
              <button className="ghost text-xs" title={`Export ${collection || 'Unfiled'}`} onClick={() => onExport(collection)}>⭳</button>
            </div>
            {shown.filter((r) => r.collection === collection).map((r) => (
              <div key={r.id} className={`flex items-center rounded-xl border ${r.id === activeId ? 'border-accent/50 bg-raised' : 'border-line'}`}>
                <button data-saved className="row min-w-0 flex-1 py-1.5 hover:bg-transparent" title={r.request.url} onClick={() => onOpen(r)}>
                  <span className="w-11 shrink-0 text-[10px] font-semibold text-accent">{/^\s*wss?:/i.test(r.request.url) ? 'WS' : r.request.method}</span>
                  <span className="truncate">{r.name}</span>
                </button>
                <button className="ghost mr-1" title={`Delete ${r.name}`} onClick={() => onDelete(r)}>✕</button>
              </div>
            ))}
          </section>
        ))}
      </div>
    </aside>
  )
}

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ConnectionStatus } from '../../../../packages/contracts/driver.ts'
import type { HistoryEntry, Profile } from '../../../../packages/contracts/ipc.ts'
import { api } from './api.ts'
import { Atlas } from './Atlas.tsx'
import { CommandPalette, type Command } from './CommandPalette.tsx'
import { ConnectionDialog } from './ConnectionDialog.tsx'
import { ENGINES } from './engines.ts'
import { hueFor } from './hue.ts'
import { RunCard, type Run } from './RunCard.tsx'
import { SqlEditor } from './SqlEditor.tsx'

/** Old cards are dropped so a long session does not keep every result in memory. */
const MAX_RUNS = 30

export function App() {
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [connected, setConnected] = useState<Record<string, ConnectionStatus>>({})
  const [activeId, setActiveId] = useState<string>()
  const [database, setDatabase] = useState<string>()
  const [inTransaction, setInTransaction] = useState<Record<string, boolean>>({})
  const [runs, setRuns] = useState<Run[]>([])
  const [draft, setDraft] = useState({ sql: 'SELECT VERSION();', version: 0 })
  const [dialog, setDialog] = useState<{ profile?: Profile }>()
  const [menuFor, setMenuFor] = useState<string>()
  const [palette, setPalette] = useState(false)
  const [atlas, setAtlas] = useState(true)
  const [history, setHistory] = useState<HistoryEntry[]>()
  const [notice, setNotice] = useState<{ text: string; bad?: boolean }>()
  const [dark, setDark] = useState(() => localStorage.getItem('theme') !== 'light')
  const stream = useRef<HTMLDivElement>(null)

  const active = profiles.find((p) => p.id === activeId)
  const status = activeId ? connected[activeId] : undefined
  const busy = runs.some((r) => r.status === 'running' && r.connectionId === activeId)
  const transaction = !!activeId && !!inTransaction[activeId]
  const live = status && activeId ? hueFor(activeId) : undefined
  const engine = ENGINES[active?.engine ?? 'mysql']

  const say = useCallback((text: string, bad = false) => setNotice({ text, bad }), [])
  const refresh = useCallback(() => api.listProfiles().then(setProfiles, (e: Error) => say(e.message, true)), [say])

  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    localStorage.setItem('theme', dark ? 'dark' : 'light')
  }, [dark])
  useEffect(() => {
    document.documentElement.style.setProperty('--hue', String(live ?? 255))
  }, [live])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(undefined), notice.bad ? 8000 : 3500)
    return () => clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    stream.current?.scrollTo({ top: stream.current.scrollHeight })
  }, [runs])

  const attempt = async (label: string, work: () => Promise<void>) => {
    try {
      await work()
    } catch (e) {
      say(`${label}: ${(e as Error).message}`, true)
    }
  }

  // The session is gone, and with it any open transaction.
  const forget = (id: string) => {
    setConnected(({ [id]: _, ...rest }) => rest)
    setInTransaction(({ [id]: _, ...rest }) => rest)
  }

  const connect = (profile: Profile) =>
    attempt(profile.name, async () => {
      setActiveId(profile.id)
      // MySQL opens on the profile's database; PostgreSQL browses schemas inside it.
      setDatabase(profile.engine === 'mysql' ? profile.database || undefined : undefined)
      if (connected[profile.id]) return
      say(`Connecting to ${profile.name}…`)
      const result = await api.connect(profile.id)
      setConnected((c) => ({ ...c, [profile.id]: result }))
      say(`Connected to ${profile.name}`)
    })

  const disconnect = (profile: Profile) =>
    attempt(profile.name, async () => {
      await api.disconnect(profile.id)
      forget(profile.id)
      say(`Disconnected from ${profile.name}`)
    })

  const remove = (profile: Profile) =>
    attempt(profile.name, async () => {
      if (!window.confirm(`Delete the connection "${profile.name}" and its saved password?`)) return
      await api.deleteProfile(profile.id)
      forget(profile.id)
      if (activeId === profile.id) setActiveId(undefined)
      await refresh()
    })

  const update = (id: string, change: Partial<Run>) =>
    setRuns((all) => all.map((r) => (r.id === id ? { ...r, ...change } : r)))

  const run = async (sql: string) => {
    if (!active || !status) return say('Connect to a server before running a query.', true)
    if (!sql.trim()) return
    if (busy) return say('A query is already running on this connection.', true)
    const id = crypto.randomUUID()
    const entry: Run = {
      id, sql, database, connectionId: active.id, connectionName: active.name,
      hue: hueFor(active.id), startedAt: Date.now(), status: 'running',
    }
    setRuns((all) => [...all, entry].slice(-MAX_RUNS))
    try {
      const result = await api.query({ connectionId: active.id, executionId: id, sql, database })
      update(id, result ? { status: 'done', result } : { status: 'declined' })
    } catch (e) {
      const message = (e as Error).message
      update(id, { status: 'error', error: message })
      if (/connection (lost|closed)|host stopped/i.test(message)) forget(active.id)
    }
  }

  const cancel = (target: Run) =>
    attempt('Cancel', () => api.cancel({ connectionId: target.connectionId, executionId: target.id }))

  const tx = (action: 'begin' | 'commit' | 'rollback') =>
    attempt(action, async () => {
      if (!activeId || !status || busy) return
      const open = (value: boolean) => setInTransaction((t) => ({ ...t, [activeId]: value }))
      try {
        await api.transaction({ connectionId: activeId, action })
      } finally {
        if (action === 'commit') open(false)
      }
      open(action === 'begin')
      say(action === 'begin' ? 'Transaction opened' : action === 'commit' ? 'Committed' : 'Rolled back')
    })

  const load = (sql: string) => {
    setDraft((d) => ({ sql, version: d.version + 1 }))
    setHistory(undefined)
  }

  const showHistory = () => attempt('History', async () => setHistory(await api.history()))

  const commands: Command[] = [
    { title: 'Connection: New database connection', run: () => setDialog({}) },
    { title: 'Query: Run', run: () => void run(draft.sql) },
    { title: 'Query: History', run: () => void showHistory() },
    { title: 'Transaction: Begin', run: () => void tx('begin') },
    { title: 'Transaction: Commit', run: () => void tx('commit') },
    { title: 'Transaction: Rollback', run: () => void tx('rollback') },
    { title: 'Stream: Clear finished runs', run: () => setRuns((all) => all.filter((r) => r.status === 'running')) },
    { title: 'View: Toggle Atlas', run: () => setAtlas((a) => !a) },
    { title: 'View: Toggle light / dark theme', run: () => setDark((d) => !d) },
    ...profiles.map((p) => ({ title: `Connect: ${p.name}`, run: () => void connect(p) })),
  ]

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      if (mod && (key === 'k' || (e.shiftKey && key === 'p'))) {
        e.preventDefault()
        setPalette((open) => !open)
      } else if (mod && key === 'b') {
        e.preventDefault()
        setAtlas((a) => !a)
      } else if (key === 'escape') {
        setHistory(undefined)
        setMenuFor(undefined)
      }
    }
    // Capture phase, so the editor does not swallow these.
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  return (
    <div className="flex h-full flex-col gap-3 p-3">
      <header className="glass relative z-10 flex shrink-0 items-center gap-3 px-4 py-2">
        <h1 className="m-0 text-base font-bold tracking-tight">
          Dev<span className="text-accent">Nex</span>
        </h1>
        <nav className="flex min-w-0 flex-1 flex-wrap items-center gap-2" aria-label="Connections">
          {profiles.map((p) => {
            const on = !!connected[p.id]
            const current = p.id === activeId
            return (
              <div key={p.id} className="relative" style={{ '--hue': hueFor(p.id) } as React.CSSProperties}>
                <div className={`flex items-center rounded-full border ${current ? 'border-accent bg-raised' : 'border-line'}`}>
                  <button data-connection className="flex cursor-pointer items-center gap-2 rounded-full py-1 pl-3 pr-1" title={`${p.user}@${p.host}:${p.port}`} onClick={() => connect(p)}>
                    <span className={`size-2 rounded-full ${on ? 'bg-accent shadow-[0_0_8px_var(--accent)]' : 'border border-muted'}`} />
                    {p.name}
                  </button>
                  <button className="ghost px-2" title="Connection options" aria-expanded={menuFor === p.id} onClick={() => setMenuFor(menuFor === p.id ? undefined : p.id)}>⋯</button>
                </div>
                {menuFor === p.id && (
                  <div className="rise absolute left-0 top-9 w-40 rounded-xl border border-line bg-solid p-1 shadow-2xl" onClick={() => setMenuFor(undefined)}>
                    {on && <button className="row" onClick={() => disconnect(p)}>Disconnect</button>}
                    <button className="row" onClick={() => setDialog({ profile: p })}>Edit</button>
                    <button className="row text-danger" onClick={() => remove(p)}>Delete</button>
                  </div>
                )}
              </div>
            )
          })}
          <button className="ghost border border-dashed border-line" title="New connection" onClick={() => setDialog({})}>+ Server</button>
        </nav>
        <button className="ghost flex items-center gap-2 border border-line" title="Command palette" onClick={() => setPalette(true)}>
          Jump to… <kbd className="text-[10px]">Ctrl K</kbd>
        </button>
        <button className="ghost" title="Toggle theme" onClick={() => setDark(!dark)}>{dark ? '☀' : '☾'}</button>
      </header>

      <div className="flex min-h-0 flex-1 gap-3">
        {status && activeId && atlas && (
          <Atlas key={activeId} connectionId={activeId} database={database} onDatabase={setDatabase} onPreview={(db, table) => void run(`SELECT * FROM ${engine.quote(db)}.${engine.quote(table)} LIMIT 100;`)} />
        )}

        <main className="flex min-w-0 flex-1 flex-col gap-3">
          <div ref={stream} className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto" aria-label="Run stream">
            {runs.length === 0 && (
              <div className="m-auto max-w-sm text-center">
                <p className="m-0 text-2xl font-semibold tracking-tight">{status ? 'The stream is clear.' : 'Pick a server to begin.'}</p>
                <p className="text-muted">
                  {status
                    ? 'Write below and press Ctrl+Enter. Each run lands here with its results.'
                    : profiles.length
                      ? 'Choose a connection at the top.'
                      : 'No connections yet. Press “+ Server” to add a database.'}
                </p>
              </div>
            )}
            {runs.map((r, i) => (
              <div key={r.id} className={`shrink-0 ${i === 0 ? 'mt-auto' : ''}`}>
                <RunCard run={r} onReuse={load} onCancel={() => void cancel(r)} onDismiss={() => setRuns((all) => all.filter((x) => x.id !== r.id))} />
              </div>
            ))}
          </div>

          <section
            aria-label="Composer"
            className={`glass relative shrink-0 ${transaction ? 'border-warn shadow-[0_0_28px_-6px_var(--warn)]' : 'shadow-[0_8px_40px_-12px_var(--glow)]'}`}
          >
            {history && (
              <div className="rise absolute inset-x-0 bottom-full mb-2 max-h-72 overflow-auto rounded-2xl border border-line bg-solid p-2 shadow-2xl" role="dialog" aria-label="History">
                {!history.length && <p className="px-2 text-muted">Nothing has been run yet.</p>}
                {history.map((h, i) => (
                  <button key={i} className="row font-mono text-xs" title="Load into the composer" onClick={() => load(h.sql)}>
                    <span className={h.error ? 'text-danger' : 'text-ok'}>●</span>
                    <span className="whitespace-nowrap text-muted">{new Date(h.at).toLocaleString()}</span>
                    <span className="truncate">{h.sql}</span>
                  </button>
                ))}
              </div>
            )}
            {transaction && (
              <div className="flex items-center gap-2 border-b border-line px-4 py-1.5 text-warn">
                <span className="flex-1 font-semibold">Transaction open. Nothing is saved until you commit.</span>
                <button className="btn" disabled={busy} onClick={() => tx('commit')}>Commit</button>
                <button className="btn" disabled={busy} onClick={() => tx('rollback')}>Rollback</button>
              </div>
            )}
            <div className="px-2 pt-2">
              <SqlEditor key={`${draft.version}-${active?.engine}`} engine={active?.engine ?? 'mysql'} value={draft.sql} dark={dark} onChange={(sql) => setDraft((d) => ({ ...d, sql }))} onRun={(sql) => void run(sql)} />
            </div>
            <div className="flex items-center gap-2 px-3 pb-2 pt-1">
              {status && (
                <button className="ghost" aria-pressed={atlas} title="Ctrl+B" onClick={() => setAtlas(!atlas)}>Atlas</button>
              )}
              <button className="ghost" onClick={() => (history ? setHistory(undefined) : void showHistory())}>History</button>
              {status && !transaction && <button className="ghost" disabled={busy} onClick={() => tx('begin')}>Begin transaction</button>}
              <span className="flex-1 truncate text-right text-xs text-muted">
                {status ? `${active?.name}${database ? ` / ${database}` : ''} · ${engine.label} ${status.serverVersion} · ${status.secure ? 'TLS' : 'no TLS'}` : 'Not connected'}
              </span>
              <button className="btn btn-primary" disabled={!status || busy} title="Ctrl+Enter runs the selection or everything" onClick={() => run(draft.sql)}>Run ↑</button>
            </div>
          </section>
        </main>
      </div>

      {notice && (
        <div role="status" className={`rise fixed right-5 top-16 z-20 max-w-md rounded-xl border border-line bg-solid px-4 py-2 shadow-2xl ${notice.bad ? 'text-danger' : ''}`}>
          {notice.text}
        </div>
      )}
      {dialog && (
        <ConnectionDialog
          profile={dialog.profile}
          onClose={() => setDialog(undefined)}
          onSaved={() => {
            // Edited settings apply from the next connect.
            if (dialog.profile) {
              const id = dialog.profile.id
              void api.disconnect(id).catch(() => {})
              forget(id)
            }
            setDialog(undefined)
            void refresh()
          }}
        />
      )}
      {palette && <CommandPalette commands={commands} onClose={() => setPalette(false)} />}
    </div>
  )
}

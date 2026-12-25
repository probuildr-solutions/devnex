import { GLOBALS_ID } from '../../../../packages/contracts/http.ts'
import { confirmAction } from './confirm.tsx'
import { useVoice } from './useVoice.ts'
import { VoiceCore } from './VoiceCore.tsx'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ConnectionStatus } from '../../../../packages/contracts/driver.ts'
import type { Server } from '../../../../packages/contracts/ssh.ts'
import type { AiPreview } from '../../../../packages/contracts/ai.ts'
import type { Environment, SocketEvent } from '../../../../packages/contracts/http.ts'
import type { StoredCall } from '../../../../packages/contracts/http.ts'
import type { HistoryEntry, Profile } from '../../../../packages/contracts/ipc.ts'
import { AiCard, type AiRun } from './AiCard.tsx'
import { AiSettingsDialog } from './AiSettingsDialog.tsx'
import { AnalyseSchemaDialog, type Analysing } from './AnalyseSchemaDialog.tsx'
import { api } from './api.ts'
import { TitleBar, type MenuSpec } from './Hud.tsx'
import { Backdrop, Boot } from './Nexus.tsx'
import { Reactor, type ReactorMenu } from './Reactor.tsx'
import { ConfirmHost } from './confirm.tsx'
import { AskAiDialog, type Asking, type AiTask } from './AskAiDialog.tsx'
import { ApiAtlas } from './ApiAtlas.tsx'
import { AtlasResizer } from './AtlasResizer.tsx'
import { CollectionCard, runSteps, stepsFor, type CollectionRun } from './CollectionCard.tsx'
import { Atlas } from './Atlas.tsx'
import { FollowUpDialog } from './FollowUpDialog.tsx'
import { DebugApiDialog } from './DebugApiDialog.tsx'
import { CommandPalette, type Command } from './CommandPalette.tsx'
import { ConnectionDialog } from './ConnectionDialog.tsx'
import { ENGINES } from './engines.ts'
import { EnvironmentDialog } from './EnvironmentDialog.tsx'
import { HttpComposer } from './HttpComposer.tsx'
import { HttpRunCard, type HttpRun } from './HttpRunCard.tsx'
import { ImportDialog } from './ImportDialog.tsx'
import { JobCard, type JobRun } from './JobCard.tsx'
import { RunCard, type Run } from './RunCard.tsx'
import { SocketCard } from './SocketCard.tsx'
import { applySocketEvents, isLive, type SocketRun } from './socket-run.ts'
import { RemoteAtlas } from './RemoteAtlas.tsx'
import { ServerDialog } from './ServerDialog.tsx'
import { SqlEditor } from './SqlEditor.tsx'
import { useCompletionSchema } from './useCompletionSchema.ts'
import { TerminalCard, type SshRun } from './TerminalCard.tsx'
import { disposeTerminal } from './terminals.ts'
import { TunnelCard, type TunnelRun } from './TunnelCard.tsx'
import { TunnelDialog } from './TunnelDialog.tsx'
import { useSsh } from './useSsh.ts'
import { useApiStudio } from './useApiStudio.ts'
import { useTransfers } from './useTransfers.ts'

/** Old cards are dropped so a long session does not keep every result in memory. */
type StreamRun = Run | HttpRun | SocketRun | SshRun | TunnelRun | JobRun | AiRun | CollectionRun
type Studio = 'data' | 'api' | 'ssh'

const MAX_RUNS = 30

export function App() {
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [connected, setConnected] = useState<Record<string, ConnectionStatus>>({})
  const [activeId, setActiveId] = useState<string>()
  const [database, setDatabase] = useState<string>()
  const [inTransaction, setInTransaction] = useState<Record<string, boolean>>({})
  const [runs, setRuns] = useState<StreamRun[]>([])
  const [studio, setStudio] = useState<Studio>(() => {
    const stored = localStorage.getItem('studio')
    return stored === 'api' || stored === 'ssh' ? stored : 'data'
  })
  const [tunnelDialog, setTunnelDialog] = useState(false)
  const [asking, setAsking] = useState<Asking>()
  const [aiSetup, setAiSetup] = useState(false)
  const [schemaVersion, setSchemaVersion] = useState(0)
  const [debugging, setDebugging] = useState<HttpRun | SocketRun>()
  const [following, setFollowing] = useState<AiRun>()
  const [analysing, setAnalysing] = useState<Analysing>()
  /** Set while choosing how an import should treat failures; no table means a SQL file. */
  const [importing, setImporting] = useState<{ table?: string }>()
  const [serverDialog, setServerDialog] = useState<{ server?: Server }>()
  const [envDialog, setEnvDialog] = useState<{ environment?: Environment }>()
  const [draft, setDraft] = useState({ sql: 'SELECT VERSION();', version: 0 })
  const [dialog, setDialog] = useState<{ profile?: Profile }>()
    const [palette, setPalette] = useState(false)
  const [atlas, setAtlas] = useState(false)
  /** The reactor, which the app opens on. */
  const [reactor, setReactor] = useState(true)
  const closeReactor = useCallback(() => setReactor(false), [])
  const [history, setHistory] = useState<HistoryEntry[]>()
  const [notice, setNotice] = useState<{ text: string; bad?: boolean }>()
  const [dark, setDark] = useState(() => localStorage.getItem('theme') !== 'light')
  const stream = useRef<HTMLDivElement>(null)

  const active = profiles.find((p) => p.id === activeId)
  const status = activeId ? connected[activeId] : undefined
  const busy = runs.some((r) => r.kind === 'sql' && r.status === 'running' && r.connectionId === activeId)
  const transaction = !!activeId && !!inTransaction[activeId]
  const engine = ENGINES[active?.engine ?? 'mysql']

  const say = useCallback((text: string, bad = false) => setNotice({ text, bad }), [])
  const refresh = useCallback(() => api.listProfiles().then(setProfiles, (e: Error) => say(e.message, true)), [say])

  const addRun = useCallback((run: StreamRun) => setRuns((all) => {
    const next = [...all, run]
    // Open sockets are never pushed out of the stream: they would keep running unseen.
    while (next.length > MAX_RUNS) {
      const oldest = next.findIndex((r) => !isLive(r))
      if (oldest < 0) break
      next.splice(oldest, 1)
    }
    return next
  }), [])
  const patchRun = (id: string, change: Partial<Run> | Partial<HttpRun> | Partial<SocketRun> | Partial<SshRun> | Partial<TunnelRun> | Partial<AiRun> | Partial<CollectionRun>, onlyIfStatus?: string) =>
    setRuns((all) => all.map((r) =>
      r.id === id && (!onlyIfStatus || r.status === onlyIfStatus) ? ({ ...r, ...change } as StreamRun) : r))
  const onSocket = useCallback((events: SocketEvent[]) => setRuns((all) => applySocketEvents(all, events)), [])
  // Closing a card also takes it out of the request that kept it.
  const dropRun = (id: string) => {
    const run = runs.find((r) => r.id === id)
    if (run && 'thread' in run && run.thread && kept.current.has(id)) void api.dropCall({ requestId: run.thread, callId: id })
    setRuns((all) => all.filter((r) => r.id !== id))
  }
  const closeSessions = useCallback((id: string | undefined, reason: string) =>
    setRuns((all) => all.map((r) =>
      (r.kind === 'ssh' || r.kind === 'tunnel') && (!id || r.id === id) && (r.status === 'open' || r.status === 'connecting')
        ? { ...r, status: 'closed', reason }
        : r)), [])
  const sshStudio = useSsh({ say, add: addRun, update: patchRun, closeSessions })
  // Terminals are kept outside React: release the ones whose card has gone.
  const terminalIds = useRef(new Set<string>())
  useEffect(() => {
    const present = new Set(runs.filter((r) => r.kind === 'ssh').map((r) => r.id))
    for (const id of terminalIds.current) if (!present.has(id)) disposeTerminal(id)
    terminalIds.current = present
  }, [runs])
  const openShells = runs.filter((r): r is SshRun => r.kind === 'ssh' && r.status === 'open')
  const activeShell = openShells.find((r) => r.id === sshStudio.activeId) ?? openShells.at(-1)
  const applyJob = useCallback((id: string | undefined, job: JobRun['job'], error?: string) =>
    setRuns((all) => all.map((r) =>
      r.kind === 'job' && (id ? r.id === id : r.status === 'running')
        ? { ...r, job: job ?? r.job, status: job?.state ?? 'error', error: job?.error ?? error }
        : r)), [])
  const transfers = useTransfers({ say, add: addRun, apply: applyJob })
  const here = active && status
    ? { connectionId: active.id, connectionName: active.name, database }
    : undefined
  const runFile = () => (here ? setImporting({}) : say('Connect to a server before running a SQL file.', true))
  const apiStudio = useApiStudio({ say, add: addRun, update: patchRun, onSocket })
  useEffect(() => localStorage.setItem('studio', studio), [studio])

  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    localStorage.setItem('theme', dark ? 'dark' : 'light')
  }, [dark])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(undefined), notice.bad ? 8000 : 3500)
    return () => clearTimeout(timer)
  }, [notice])
  // API cards belong to the request they were made in. What is still running shows wherever you are.
  const visible = runs.filter((r) => !('thread' in r) || r.thread === undefined || r.thread === apiStudio.thread || isLive(r) || r.status === 'running')
  useEffect(() => {
    stream.current?.scrollTo({ top: stream.current.scrollHeight })
  }, [runs, apiStudio.thread])

  // Collections being run, so that Cancel reaches the request in flight and stops the ones after it.
  const running = useRef(new Map<string, { stop: boolean; executionId?: string }>())
  const threadNow = useRef(apiStudio.thread)
  threadNow.current = apiStudio.thread
  const runCollection = async (collection: string) => {
    const requests = apiStudio.requests
      .filter((r) => r.collection === collection && !/^\s*wss?:/i.test(r.request.url))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    const title = collection || 'Unfiled'
    if (!requests.length) return say(`There is nothing to run in ${title}`, true)
    const methods = [...new Set(requests.map((r) => r.request.method))].map((m) => `${requests.filter((r) => r.request.method === m).length} ${m}`).join(', ')
    if (!(await confirmAction(`Send ${requests.length} request(s) from "${title}", one after another (${methods})?`, 'Run'))) return
    const id = crypto.randomUUID()
    const state: { stop: boolean; executionId?: string } = { stop: false }
    running.current.set(id, state)
    addRun({ kind: 'collection', id, title, startedAt: Date.now(), status: 'running', steps: stepsFor(requests) })
    await runSteps(requests, {
      send: (saved, executionId) => {
        state.executionId = executionId
        return api.sendHttp({ executionId, environmentId: saved.environmentId, request: saved.request })
      },
      keep: (saved, call) => {
        const environmentName = apiStudio.environments.find((e) => e.id === saved.environmentId)?.name
        kept.current.add(call.id)
        void api.keepCall({ requestId: saved.id, call: { ...call, environmentName } }).catch((e: Error) => say(e.message, true))
        if (threadNow.current === saved.id) addRun({ ...call, environmentName, thread: saved.id } as StreamRun)
      },
      show: (steps, status) => patchRun(id, { steps, status }),
      stopped: () => state.stop,
    })
    running.current.delete(id)
    apiStudio.reload()
  }
  const cancelCollection = (id: string) => {
    const state = running.current.get(id)
    if (!state) return
    state.stop = true
    if (state.executionId) apiStudio.cancel(state.executionId)
  }

  // A saved request brings back its calls, and keeps each one that finishes in it.
  const kept = useRef(new Set<string>())
  const savedThread = apiStudio.requests.some((r) => r.id === apiStudio.thread) ? apiStudio.thread : undefined
  useEffect(() => {
    if (!savedThread) return
    api.requestCalls(savedThread).then((calls) => setRuns((all) => {
      const here = new Set(all.map((r) => r.id))
      for (const call of calls) kept.current.add(call.id)
      const missing = calls.filter((c) => !here.has(c.id)).map((c): StreamRun => ({ ...c, thread: savedThread }))
      return missing.length ? [...all, ...missing].sort((a, b) => a.startedAt - b.startedAt) : all
    }), (e: Error) => say(e.message, true))
  }, [savedThread, say])
  useEffect(() => {
    for (const r of runs) {
      if ((r.kind !== 'http' && r.kind !== 'ws') || isLive(r) || r.status === 'running' || kept.current.has(r.id)) continue
      const { thread, ...call } = r
      if (!thread || !apiStudio.requests.some((s) => s.id === thread)) continue
      kept.current.add(r.id)
      api.keepCall({ requestId: thread, call: call as StoredCall }).catch((e: Error) => say(e.message, true))
    }
  }, [runs, apiStudio.requests, say])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = stream.current
      const from = e.target as HTMLElement
      if (!el || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || el.contains(from)) return
      if (from.closest('input, textarea, select, [contenteditable=true], .xterm, [role=dialog], [role=listbox], .fade-y')) return
      const page = el.clientHeight * 0.8
      const top = { PageDown: el.scrollTop + page, PageUp: el.scrollTop - page, ArrowDown: el.scrollTop + 60, ArrowUp: el.scrollTop - 60, Home: 0, End: el.scrollHeight }[e.key]
      if (top === undefined) return
      e.preventDefault()
      el.scrollTo({ top, behavior: e.repeat ? 'instant' : 'smooth' })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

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
      if (!(await confirmAction(`Delete the connection "${profile.name}" and its saved password?`))) return
      await api.deleteProfile(profile.id)
      forget(profile.id)
      if (activeId === profile.id) setActiveId(undefined)
      await refresh()
    })

  const names = useCompletionSchema(connected[activeId ?? ''] ? activeId : undefined, database, schemaVersion)
  const completion = useMemo(() => (database ? { database, tables: names } : undefined), [database, names])

  const run = async (sql: string) => {
    if (!active || !status) return say('Connect to a server before running a query.', true)
    if (!sql.trim()) return
    if (busy) return say('A query is already running on this connection.', true)
    const id = crypto.randomUUID()
    const entry: Run = {
      kind: 'sql', id, sql, database, connectionId: active.id, connectionName: active.name,
      startedAt: Date.now(), status: 'running',
    }
    addRun(entry)
    try {
      const result = await api.query({ connectionId: active.id, executionId: id, sql, database })
      patchRun(id, result ? { status: 'done', result } : { status: 'declined' })
      // New or dropped tables and columns should show up in completion.
      if (/^\s*(create|alter|drop|rename)\b/i.test(sql)) setSchemaVersion((v) => v + 1)
    } catch (e) {
      const message = (e as Error).message
      patchRun(id, { status: 'error', error: message })
      if (/connection (lost|closed)|host stopped/i.test(message)) forget(active.id)
    }
  }

  /** Opens the assistant; a failed run brings its own statement, error and connection. */
  const askAi = (task: AiTask, failed?: Run) =>
    attempt('AI', async () => {
      if (!(await api.getAiSettings())) return setAiSetup(true)
      const connectionId = failed?.connectionId ?? activeId
      const profile = profiles.find((p) => p.id === connectionId)
      const chosen = failed ? failed.database : database
      // PostgreSQL has a default schema; MySQL needs a database to be chosen.
      const namespace = chosen ?? (profile?.engine === 'postgresql' ? 'public' : undefined)
      setAsking({
        task, engine: profile?.engine ?? 'mysql', sql: failed?.sql ?? draft.sql, error: failed?.error,
        schema: connectionId && connected[connectionId] && namespace ? { connectionId, database: namespace } : undefined,
      })
    })

  const debugApi = (target: HttpRun | SocketRun) =>
    attempt('AI', async () => {
      if (await api.getAiSettings()) setDebugging(target)
      else setAiSetup(true)
    })

  const analyse = () =>
    attempt('AI', async () => {
      if (!active || !status || !database) return say('Choose a database in Atlas to analyse.', true)
      if (!(await api.getAiSettings())) return setAiSetup(true)
      setAnalysing({ engine: active.engine, connectionId: active.id, database })
    })

  const sendAi = async (id: string, title: string, preview: AiPreview) => {
    setAsking(undefined)
    setDebugging(undefined)
    setAnalysing(undefined)
    setFollowing(undefined)
    addRun({ kind: 'ai', id, thread: studio === 'api' ? apiStudio.thread : undefined, title, model: preview.model, startedAt: Date.now(), status: 'running' })
    try {
      const answer = await api.askAi(id)
      patchRun(id, { status: 'done', answer }, 'running')
    } catch (e) {
      patchRun(id, { status: 'error', error: (e as Error).message }, 'running')
    }
  }

  const cancelAi = (id: string) => {
    patchRun(id, { status: 'cancelled' }, 'running')
    void attempt('Cancel', () => api.cancelAi(id))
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

  const editGlobals = () => {
    setStudio('api')
    setEnvDialog({ environment: apiStudio.globals ?? { id: GLOBALS_ID, name: 'Globals', variables: [] } })
  }
  const listed: Command[] = [
    { title: 'Studio: Data', run: () => setStudio('data') },
    { title: 'Studio: Files & Shell', run: () => setStudio('ssh') },
    { title: 'SSH: Tunnels', run: () => { setStudio('ssh'); setTunnelDialog(true) } },
    { title: 'SSH: New server', run: () => { setStudio('ssh'); setServerDialog({}) } },
    ...sshStudio.servers.map((server) => ({ title: `SSH: Open shell on ${server.name}`, run: () => { setStudio('ssh'); void sshStudio.connect(server) } })),
    { title: 'Studio: API', run: () => setStudio('api') },
    { title: 'API: New request', run: () => { setStudio('api'); apiStudio.clear() } },
    { title: 'API: Import collection…', run: () => { setStudio('api'); void apiStudio.importCollection() } },
    { title: 'API: New environment', run: () => setEnvDialog({}) },
    { title: 'API: Global variables', run: () => editGlobals() },
    { title: 'Connection: New database connection', run: () => setDialog({}) },
    { title: 'Query: Run', run: () => void run(draft.sql) },
    { title: 'AI: Ask about SQL…', run: () => { setStudio('data'); void askAi('write') } },
    { title: 'AI: Analyse schema…', run: () => { setStudio('data'); void analyse() } },
    { title: 'AI: Provider settings', run: () => setAiSetup(true) },
    { title: 'Data: Run SQL file…', run: () => { setStudio('data'); runFile() } },
    { title: 'Query: History', run: () => void showHistory() },
    { title: 'Transaction: Begin', run: () => void tx('begin') },
    { title: 'Transaction: Commit', run: () => void tx('commit') },
    { title: 'Transaction: Rollback', run: () => void tx('rollback') },
    { title: 'Stream: Clear finished runs', run: () => setRuns((all) => all.filter((r) => r.status === 'running')) },
    { title: 'View: Toggle Atlas', run: () => setAtlas((a) => !a) },
    { title: 'View: Toggle light / dark theme', run: () => setDark((d) => !d) },
    ...profiles.map((p) => ({ title: `Connect: ${p.name}`, run: () => void connect(p) })),
  ]
  const edit = (action: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll' | 'zoomIn' | 'zoomOut' | 'zoomReset' | 'fullScreen' | 'close') => () => void api.windowControl(action)
  const menus: MenuSpec[] = [
    { name: 'File', items: [
      { label: 'New database connection', run: () => { setStudio('data'); setDialog({}) } },
      { label: 'New environment', run: () => { setStudio('api'); setEnvDialog({}) } },
      { label: 'Global variables', run: () => editGlobals() },
      { label: 'New request', run: () => { setStudio('api'); apiStudio.clear() } },
      { label: 'New SSH server', run: () => { setStudio('ssh'); setServerDialog({}) } },
      null,
      { label: 'Import collection…', run: () => { setStudio('api'); void apiStudio.importCollection() } },
      { label: 'Run SQL file…', run: () => { setStudio('data'); runFile() } },
      { label: 'SSH tunnels', run: () => { setStudio('ssh'); setTunnelDialog(true) } },
      { label: 'AI provider settings', run: () => setAiSetup(true) },
      null,
      { label: 'Exit', run: edit('close') },
    ] },
    { name: 'Edit', items: [
      { label: 'Undo', keys: 'Ctrl Z', run: edit('undo') },
      { label: 'Redo', keys: 'Ctrl Y', run: edit('redo') },
      null,
      { label: 'Cut', keys: 'Ctrl X', run: edit('cut') },
      { label: 'Copy', keys: 'Ctrl C', run: edit('copy') },
      { label: 'Paste', keys: 'Ctrl V', run: edit('paste') },
      { label: 'Select all', keys: 'Ctrl A', run: edit('selectAll') },
    ] },
    { name: 'View', items: [
      { label: 'Data', run: () => setStudio('data') },
      { label: 'API', run: () => setStudio('api') },
      { label: 'Files & Shell', run: () => setStudio('ssh') },
      null,
      { label: 'Command palette', keys: 'Ctrl K', run: () => setPalette(true) },
      { label: 'Toggle Atlas', keys: 'Ctrl B', run: () => setAtlas((a) => !a) },
      { label: 'Toggle light or dark', run: () => setDark((d) => !d) },
      null,
      { label: 'Zoom in', run: edit('zoomIn') },
      { label: 'Zoom out', run: edit('zoomOut') },
      { label: 'Reset zoom', run: edit('zoomReset') },
      { label: 'Full screen', run: edit('fullScreen') },
    ] },
    { name: 'Run', items: [
      { label: 'Run query', keys: 'Ctrl Enter', run: () => { setStudio('data'); void run(draft.sql) } },
      { label: 'Begin transaction', run: () => void tx('begin') },
      { label: 'Commit', run: () => void tx('commit') },
      { label: 'Rollback', run: () => void tx('rollback') },
      null,
      { label: 'Clear finished runs', run: () => setRuns((all) => all.filter((r) => r.status === 'running')) },
    ] },
  ]

  // Said as well as typed: these are what the title bar, composer and reactor do.
  const spoken: Command[] = [
    { title: 'Reactor: Open', run: () => setReactor(true) },
    { title: 'Reactor: Close', run: () => setReactor(false) },
    { title: 'Request: Send', run: () => { setStudio('api'); setReactor(false); void apiStudio.send() } },
    { title: 'Command: Palette', run: () => setPalette(true) },
    { title: 'Theme: Toggle', run: () => setDark((d) => !d) },
    { title: 'Panel: Toggle side', run: () => setAtlas((a) => !a) },
    { title: 'Window: Minimize', run: () => void api.windowControl('minimize') },
    { title: 'Window: Maximize', run: () => void api.windowControl('toggleMaximize') },
    { title: 'Window: Close', run: () => void confirmAction('Close DevNex?', 'Close').then((yes) => { if (yes) void api.windowControl('close') }) },
  ]
  // Filled in below with everything the palette offers.
  const voiceCommands = useRef<Command[]>([])
  const voice = useVoice(voiceCommands, say)
  const toggleVoice = useRef(voice.toggle)
  toggleVoice.current = voice.toggle

  // There is no menu bar, so the palette carries what the menus held.
  const commands: Command[] = [
    { title: voice.state === 'off' ? 'Voice: Start listening' : 'Voice: Stop listening', run: voice.toggle },
    ...spoken,
    ...listed,
    ...menus.flatMap((menu) => menu.items.flatMap((item) => (item ? [{ title: `${menu.name}: ${item.label}`, run: item.run }] : []))),
  ]

  // Whatever the palette offers can be said. Exit closes without asking, so "close window" stands in for it.
  voiceCommands.current = commands.filter((c) => c.title !== 'File: Exit')

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      // A focused terminal owns the keyboard; only the command palette reaches past it.
      if ((e.target as Element).closest?.('.xterm') && !(mod && e.shiftKey && key === 'p')) return
      if (mod && e.shiftKey && e.code === 'Space') {
        e.preventDefault()
        toggleVoice.current()
      } else if (mod && (key === 'k' || (e.shiftKey && key === 'p'))) {
        e.preventDefault()
        setPalette((open) => !open)
      } else if (mod && key === 'b') {
        e.preventDefault()
        setAtlas((a) => !a)
      } else if (key === 'escape') {
        setHistory(undefined)
      }
    }
    // Capture phase, so the editor does not swallow these.
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const liveRuns = (kind: StreamRun['kind']) => runs.filter((r) => r.kind === kind && isLive(r)).length

  const dialogOpen = !!(dialog || envDialog || serverDialog || tunnelDialog || aiSetup || asking || following || debugging || analysing || importing || palette)
  useEffect(() => { if (dialogOpen) setReactor(false) }, [dialogOpen])
  const showAtlas = atlas && (studio !== 'data' || !!(status && activeId))
  const context = studio === 'api' ? (apiStudio.environment?.name ?? 'No environment')
    : studio === 'ssh' ? (activeShell?.serverName ?? 'No shell')
    : (profiles.find((p) => p.id === activeId)?.name ?? 'Not connected')

  // The curved menus around each slice of the reactor.
  const reactorMenus: Record<'data' | 'api' | 'ssh', ReactorMenu> = {
    data: {
      label: 'Connections',
      actions: [
        { label: '+ Server', title: 'New connection', run: () => setDialog({}) },
        { label: 'History', enter: true, run: () => void showHistory() },
        { label: 'AI setup', run: () => setAiSetup(true) },
      ],
      items: profiles.map((p) => ({
        id: p.id, name: p.name, title: `${p.user}@${p.host}:${p.port}`, kind: 'connection', on: !!connected[p.id], current: p.id === activeId,
        run: () => void connect(p),
        options: [
          ...(connected[p.id] ? [{ label: 'Disconnect', run: () => void disconnect(p) }] : []),
          { label: 'Edit', run: () => setDialog({ profile: p }) },
          { label: 'Delete', run: () => void remove(p) },
        ],
      })),
    },
    api: {
      label: 'Environments',
      actions: [
        { label: '+ Env', title: 'New environment', run: () => setEnvDialog({}) },
        { label: 'Globals', title: 'Variables every request can use', run: () => editGlobals() },
        { label: 'New call', enter: true, run: () => apiStudio.clear() },
        { label: 'Import', enter: true, run: () => void apiStudio.importCollection() },
      ],
      items: apiStudio.environments.map((env) => {
        const current = env.id === apiStudio.environment?.id
        return {
          id: env.id, name: env.name, title: current ? 'Click to use no environment' : 'Use this environment', kind: 'environment' as const, on: current, current,
          run: () => apiStudio.selectEnvironment(current ? undefined : env.id),
          options: [{ label: 'Edit', title: 'Edit environment', run: () => setEnvDialog({ environment: env }) }],
        }
      }),
    },
    ssh: {
      label: 'SSH servers',
      actions: [
        { label: '+ Server', title: 'New SSH server', run: () => setServerDialog({}) },
        { label: 'Tunnels', enter: true, run: () => setTunnelDialog(true) },
      ],
      items: sshStudio.servers.map((server) => {
        const shell = openShells.find((r) => r.serverId === server.id)
        return {
          id: server.id, name: server.name, title: shell ? 'Show this session' : 'Open a shell', kind: 'server' as const, on: !!shell, current: activeShell?.serverId === server.id,
          run: () => (shell ? sshStudio.setActiveId(shell.id) : void sshStudio.connect(server)),
          options: [
            ...(shell ? [{ label: '+ Shell', enter: true, run: () => void sshStudio.connect(server) }] : []),
            { label: 'Edit', run: () => setServerDialog({ server }) },
          ],
        }
      }),
    },
  }

  return (
    <div className="flex h-full flex-col gap-3 p-3 pt-[56px]">
      <TitleBar
        core={reactor}
        onCore={() => setReactor((open) => !open)}
        studio={studio === 'api' ? 'API' : studio === 'ssh' ? 'SHELL' : 'DATA'}
        context={context}
        running={runs.filter((r) => r.status === 'running' || r.status === 'connecting').length}
        live={Object.keys(connected).length + liveRuns('ws') + liveRuns('ssh') + liveRuns('tunnel')}
        dark={dark}
        onTheme={() => setDark((d) => !d)}
        onJump={() => setPalette(true)}
        listening={voice.state !== 'off'}
        onVoice={voice.toggle}
        panel={showAtlas}
        onPanel={() => setAtlas((open) => !open)}
      />
      <Reactor
        open={reactor}
        listening={voice.state !== 'off'}
        onVoice={voice.toggle}
        studio={studio}
        counts={{ data: Object.keys(connected).length, api: liveRuns('ws'), ssh: liveRuns('ssh') + liveRuns('tunnel') }}
        onStudio={(picked) => { if (picked !== studio) { setStudio(picked); setAtlas(false) } }}
        onEnter={(picked) => { setStudio(picked); setReactor(false) }}
        onClose={closeReactor}
        menus={reactorMenus}
      />
      <ConfirmHost />
      {/* While the microphone is on it stays in sight, whatever screen is up. */}
      {voice.state !== 'off' && (visible.length > 0 || reactor) && <div className="voice-dock"><VoiceCore small state={voice.state} heard={voice.heard} onToggle={voice.stop} /></div>}
      <Boot />
      <Backdrop studio={studio} busy={runs.some((r) => r.status === 'running' || r.status === 'connecting')} />

      <div className="flex min-h-0 flex-1 gap-3">
        {studio === 'api' && atlas && (
          <ApiAtlas onRun={(c) => void runCollection(c)} unsaved={apiStudio.unsaved} onResume={apiStudio.resume} onDiscard={apiStudio.discard} onNew={apiStudio.clear} requests={apiStudio.requests} activeId={apiStudio.draft.savedId} onOpen={apiStudio.open} onDelete={apiStudio.remove} onImport={() => void apiStudio.importCollection()} onExport={(c) => void apiStudio.exportCollection(c)} />
        )}
        {studio === 'ssh' && atlas && (
          <RemoteAtlas sessionId={activeShell?.id} title={activeShell?.serverName} transfers={sshStudio.transfers} onClear={sshStudio.clearTransfers} />
        )}
        {studio === 'data' && status && activeId && atlas && (
          <Atlas key={activeId} connectionId={activeId} database={database} onDatabase={setDatabase} onPreview={(db, table) => void run(`SELECT * FROM ${engine.quote(db)}.${engine.quote(table)} LIMIT 100;`)}
            onExport={(table) => here && void transfers.exportTable(here, table)}
            onImport={(table) => setImporting({ table })}
            onRunFile={runFile}
            onAnalyse={() => void analyse()}
          />
        )}

        {atlas && (studio === 'api' || studio === 'ssh' || (status && activeId)) && <AtlasResizer />}

        <main className="flex min-w-0 flex-1 flex-col gap-3">
          <div ref={stream} className="fade-y flex min-h-0 flex-1 flex-col gap-3 overflow-auto" aria-label="Run stream">
            {visible.length === 0 && (
              <div data-empty className="pointer-events-none fixed left-1/2 top-1/2 w-full max-w-xl -translate-x-1/2 -translate-y-1/2 text-center">
                {!reactor && <VoiceCore state={voice.state} heard={voice.heard} onToggle={voice.toggle} />}
                <p className="m-0 font-display text-xl uppercase tracking-[0.1em]">{studio === 'api' ? 'Send something.' : studio === 'ssh' ? 'Open a shell.' : status ? 'The stream is clear.' : 'Pick a server to begin.'}</p>
                <p className="text-muted">
                  {studio === 'ssh'
                    ? sshStudio.servers.length ? 'Choose a server in the reactor.' : 'Open the reactor and add a server.'
                    : studio === 'api'
                    ? 'Type a URL below and press Enter. Responses land here.'
                    : status
                    ? 'Write below and press Ctrl+Enter. Each run lands here with its results.'
                    : profiles.length
                      ? 'Choose a connection from the reactor.'
                      : 'No connections yet. Open the reactor and add a server.'}
                </p>
              </div>
            )}
            {visible.map((r, i) => (
              <div key={r.id} data-kind={r.kind} className={`shrink-0 ${i === 0 ? 'mt-auto' : ''}`}>
                {r.kind === 'ai' ? (
                  <AiCard run={r} onFollowUp={() => setFollowing(r)} onUse={(sql) => { setStudio('data'); load(sql) }} onCancel={() => cancelAi(r.id)} onDismiss={() => dropRun(r.id)} />
                ) : r.kind === 'collection' ? (
                  <CollectionCard run={r} onOpen={(requestId) => { const saved = apiStudio.requests.find((s) => s.id === requestId); if (saved) { setStudio('api'); apiStudio.open(saved) } }} onCancel={() => cancelCollection(r.id)} onDismiss={() => dropRun(r.id)} />
                ) : r.kind === 'job' ? (
                  <JobCard run={r} onCancel={() => transfers.cancel(r.id)} onDismiss={() => dropRun(r.id)} />
                ) : r.kind === 'tunnel' ? (
                  <TunnelCard run={r} onStop={() => sshStudio.stopTunnel(r.id)} onDismiss={() => dropRun(r.id)} onRestart={() => { const tunnel = sshStudio.tunnels.find((t) => t.id === r.tunnelId); if (tunnel) { dropRun(r.id); void sshStudio.startTunnel(tunnel) } }} />
                ) : r.kind === 'ssh' ? (
                  <TerminalCard run={r} active={studio === 'ssh' && r.id === activeShell?.id} onActivate={() => sshStudio.setActiveId(r.id)} onDisconnect={() => sshStudio.disconnect(r.id)} onForget={() => sshStudio.forgetHostKey(r.serverId)} onDismiss={() => dropRun(r.id)} onReconnect={() => { const server = sshStudio.servers.find((x) => x.id === r.serverId); if (server) { dropRun(r.id); void sshStudio.connect(server) } }} />
                ) : r.kind === 'ws' ? (
                  <SocketCard run={r} onSend={(data) => apiStudio.sendMessage(r.id, data)} onClose={() => apiStudio.disconnect(r.id)} onReuse={(request) => { setStudio('api'); apiStudio.reuse(request) }} onDebug={() => void debugApi(r)} onDismiss={() => dropRun(r.id)} />
                ) : r.kind === 'http' ? (
                  <HttpRunCard run={r} previous={visible.slice(0, i).findLast((o): o is HttpRun => o.kind === 'http' && o.thread === r.thread && !!o.response)?.response} onReuse={(request) => { setStudio('api'); apiStudio.reuse(request) }} onCancel={() => apiStudio.cancel(r.id)} onDebug={() => void debugApi(r)} onCopy={() => void apiStudio.copyCurl(r.request)} onDismiss={() => dropRun(r.id)} />
                ) : (
                  <RunCard run={r} onReuse={(sql) => { setStudio('data'); load(sql) }} onCancel={() => void cancel(r)} onDismiss={() => dropRun(r.id)} onFix={() => void askAi('fix', r)} onExport={connected[r.connectionId] ? () => void transfers.exportQuery(r, r.sql) : undefined} />
                )}
              </div>
            ))}
          </div>

          {studio === 'api' && (
            <section aria-label="Composer" className="glass relative shrink-0 shadow-[0_8px_40px_-12px_var(--glow)]">
              <HttpComposer draft={apiStudio.draft} socket={apiStudio.socket} busy={apiStudio.busy} environments={apiStudio.environments} onEnvironment={apiStudio.selectEnvironment} onChange={apiStudio.change} onImport={apiStudio.importCurl} onSend={() => void apiStudio.send()} onSave={() => void apiStudio.save()} onCopy={() => void apiStudio.copyDraft()} onCopyAs={apiStudio.copyAs} />
            </section>
          )}
          {studio === 'data' && (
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
              <SqlEditor key={`${draft.version}-${active?.engine}`} engine={active?.engine ?? 'mysql'} schema={completion} value={draft.sql} dark={dark} onChange={(sql) => setDraft((d) => ({ ...d, sql }))} onRun={(sql) => void run(sql)} />
            </div>
            <div className="flex items-center gap-2 px-3 pb-2 pt-1">
              {status && (
                <button className="ghost" aria-pressed={atlas} title="Ctrl+B" onClick={() => setAtlas(!atlas)}>Atlas</button>
              )}
              <button className="ghost" onClick={() => (history ? setHistory(undefined) : void showHistory())}>History</button>
              <button className="ghost text-accent" onClick={() => void askAi('write')}>✦ Ask AI</button>
              {status && !transaction && <button className="ghost" disabled={busy} onClick={() => tx('begin')}>Begin transaction</button>}
              <span className="flex-1 truncate text-right text-xs text-muted">
                {status ? `${active?.name}${database ? ` / ${database}` : ''} · ${engine.label} ${status.serverVersion} · ${status.secure ? 'TLS' : 'no TLS'}` : 'Not connected'}
              </span>
              <button className="btn btn-primary" disabled={!status || busy} title="Ctrl+Enter runs the selection or everything" onClick={() => run(draft.sql)}>Run ↑</button>
            </div>
          </section>
          )}
        </main>
      </div>

      {notice && (
        <div role="status" className={`rise fixed right-5 top-12 z-20 max-w-md rounded-xl border border-line bg-solid px-4 py-2 shadow-2xl ${notice.bad ? 'text-danger' : ''}`}>
          {notice.text}
        </div>
      )}
      {asking && (
        <AskAiDialog
          asking={asking}
          onClose={() => setAsking(undefined)}
          onSetup={() => { setAsking(undefined); setAiSetup(true) }}
          onSend={(id, title, preview) => void sendAi(id, title, preview)}
        />
      )}
      {following && (
        <FollowUpDialog run={following} onClose={() => setFollowing(undefined)} onSend={(id, title, preview) => void sendAi(id, title, preview)} />
      )}
      {debugging && (
        <DebugApiDialog
          run={debugging}
          onClose={() => setDebugging(undefined)}
          onSetup={() => { setDebugging(undefined); setAiSetup(true) }}
          onSend={(id, title, preview) => void sendAi(id, title, preview)}
        />
      )}
      {analysing && (
        <AnalyseSchemaDialog
          target={analysing}
          onClose={() => setAnalysing(undefined)}
          onSetup={() => { setAnalysing(undefined); setAiSetup(true) }}
          onSend={(id, title, preview) => void sendAi(id, title, preview)}
        />
      )}
      {aiSetup && <AiSettingsDialog onClose={() => setAiSetup(false)} onSaved={() => setAiSetup(false)} />}
      {importing && here && (
        <ImportDialog
          title={importing.table ? `Import into ${database}.${importing.table}` : `Run a SQL file on ${here.connectionName}`}
          script={!importing.table}
          onClose={() => setImporting(undefined)}
          onChoose={(skip) => {
            setImporting(undefined)
            if (importing.table) void transfers.importTable({ ...here, database: database! }, importing.table, skip ? 'skip' : 'rollback')
            else void transfers.runFile(here, skip ? 'skip' : 'stop')
          }}
        />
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
      {tunnelDialog && (
        <TunnelDialog
          servers={sshStudio.servers}
          tunnels={sshStudio.tunnels}
          onChanged={sshStudio.reload}
          onClose={() => setTunnelDialog(false)}
          onStart={(tunnel) => {
            setTunnelDialog(false)
            void sshStudio.startTunnel(tunnel)
          }}
        />
      )}
      {serverDialog && (
        <ServerDialog
          server={serverDialog.server}
          onClose={() => setServerDialog(undefined)}
          onSaved={() => {
            setServerDialog(undefined)
            sshStudio.reload()
          }}
        />
      )}
      {envDialog && (
        <EnvironmentDialog
          environment={envDialog.environment}
          onClose={() => setEnvDialog(undefined)}
          onSaved={(saved) => {
            setEnvDialog(undefined)
            apiStudio.reload()
            if (saved && saved.id !== GLOBALS_ID) apiStudio.selectEnvironment(saved.id)
          }}
        />
      )}
      {palette && <CommandPalette commands={commands} onClose={() => setPalette(false)} />}
    </div>
  )
}

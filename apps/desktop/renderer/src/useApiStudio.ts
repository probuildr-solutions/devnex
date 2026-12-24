// State and actions for API Studio. The stream itself belongs to App and is shared with queries.
import { confirmAction } from './confirm.tsx'
import { useCallback, useEffect, useState } from 'react'
import type { Environment, HttpHistoryEntry, RequestSpec, SavedRequest, SocketEvent } from '../../../../packages/contracts/http.ts'
import { parseCurl, toCurl } from '../../../../packages/core/curl.ts'
import { api } from './api.ts'
import { emptyDraft, fromSpec, toSpec, type HttpDraft } from './http-draft.ts'
import type { HttpRun } from './HttpRunCard.tsx'
import { hueFor } from './hue.ts'
import { isSocketUrl, type SocketRun } from './socket-run.ts'

export function useApiStudio({ say, add, update, onSocket }: {
  say(text: string, bad?: boolean): void
  add(run: HttpRun | SocketRun): void
  update(id: string, change: Partial<HttpRun> | Partial<SocketRun>, onlyIfStatus?: string): void
  onSocket(events: SocketEvent[]): void
}) {
  const [draft, setDraft] = useState<HttpDraft>(emptyDraft)
  const [requests, setRequests] = useState<SavedRequest[]>([])
  const [environments, setEnvironments] = useState<Environment[]>([])
  const [environmentId, setEnvironmentId] = useState(() => localStorage.getItem('environment') ?? undefined)
  const [history, setHistory] = useState<HttpHistoryEntry[]>()
  const [sending, setSending] = useState(0)
  const environment = environments.find((e) => e.id === environmentId)

  const fail = useCallback((e: Error) => say(e.message, true), [say])
  const reload = useCallback(() => {
    api.listRequests().then(setRequests, fail)
    api.listEnvironments().then(setEnvironments, fail)
  }, [fail])
  useEffect(reload, [reload])
  useEffect(() => api.onSocketEvents(onSocket), [onSocket])

  const socket = isSocketUrl(draft.url, environment?.variables)

  const connect = async () => {
    const id = crypto.randomUUID()
    const request = toSpec(draft)
    add({
      kind: 'ws', id, request, environmentName: environment?.name,
      hue: environment ? hueFor(environment.id) : 255, startedAt: Date.now(), status: 'connecting',
      messages: [], lost: 0,
    })
    try {
      const { protocol } = await api.openSocket({ sessionId: id, environmentId: environment?.id, request })
      // The server may already have closed it again.
      update(id, { status: 'open', protocol }, 'connecting')
    } catch (e) {
      update(id, { status: 'error', error: (e as Error).message }, 'connecting')
    }
  }

  const selectEnvironment = (id?: string) => {
    setEnvironmentId(id)
    if (id) localStorage.setItem('environment', id)
    else localStorage.removeItem('environment')
  }

  const change = (patch: Partial<HttpDraft>) => setDraft((d) => ({ ...d, ...patch }))

  /** A pasted curl command replaces the request being edited, keeping its saved name. */
  const importCurl = (text: string) => {
    try {
      const { request, ignored } = parseCurl(text)
      setDraft((d) => ({ ...fromSpec(request), savedId: d.savedId, name: d.name, collection: d.collection }))
      say(ignored.length ? `Imported from curl. Not used: ${ignored.join(' ')}` : 'Imported from curl')
    } catch (e) {
      fail(e as Error)
    }
  }

  const send = async () => {
    if (!draft.url.trim()) return
    if (socket) return connect()
    if (sending) return
    const id = crypto.randomUUID()
    const request = toSpec(draft)
    add({
      kind: 'http', id, request, environmentName: environment?.name,
      hue: environment ? hueFor(environment.id) : 255, startedAt: Date.now(), status: 'running',
    })
    setSending((n) => n + 1)
    try {
      const response = await api.sendHttp({ executionId: id, environmentId: environment?.id, request })
      update(id, { status: 'done', response })
      if (response.captured?.some((c) => c.ok)) reload()
    } catch (e) {
      update(id, { status: 'error', error: (e as Error).message })
    } finally {
      setSending((n) => n - 1)
    }
  }

  const copyCurl = (request: RequestSpec) =>
    api.copyText(toCurl(request)).then(() => say(`Copied as curl. {{variables}} are not filled in.${request.auth.type === 'oauth2' ? ' The OAuth token is not included.' : ''}`), fail)

  const importCollection = () =>
    api.importCollection().then((done) => {
      if (!done) return
      reload()
      const notes = [done.blanked ? `typed-in secrets were blanked in ${done.blanked}` : '', ...done.notes].filter(Boolean)
      say(`Imported ${done.imported} request(s)${notes.length ? `. Note: ${notes.join('; ')}` : ''}`)
    }, fail)

  const exportCollection = (collection: string) =>
    api.exportCollection(collection).then((count) => { if (count !== null) say(`Exported ${count} request(s)`) }, fail)

  const save = () =>
    api
      .saveRequest({ id: draft.savedId, name: draft.name, collection: draft.collection, request: toSpec(draft) })
      .then((saved) => {
        change({ savedId: saved.id })
        say(`Saved ${saved.name}`)
        reload()
      }, fail)

  const remove = async (saved: SavedRequest) => {
    if (!(await confirmAction(`Delete the saved request "${saved.name}"?`))) return
    api.deleteRequest(saved.id).then(() => {
      if (draft.savedId === saved.id) change({ savedId: undefined })
      reload()
    }, fail)
  }

  return {
    importCollection, exportCollection,
    draft, socket, change, importCurl, send, save, copyCurl, copyDraft: () => copyCurl(toSpec(draft)), remove, requests, environments, environment, selectEnvironment, reload,
    busy: !socket && sending > 0,
    history,
    closeHistory: () => setHistory(undefined),
    toggleHistory: () => (history ? setHistory(undefined) : void api.httpHistory().then(setHistory, fail)),
    reuse: (request: RequestSpec, saved?: SavedRequest) => {
      setDraft(fromSpec(request, saved))
      setHistory(undefined)
    },
    cancel: (id: string) => void api.cancelHttp(id).catch(fail),
    sendMessage: (sessionId: string, data: string) =>
      api.sendSocket({ sessionId, data }).then(() => true, (e: Error) => (fail(e), false)),
    disconnect: (id: string) => void api.closeSocket(id).catch(fail),
    clear: () => setDraft(emptyDraft),
  }
}

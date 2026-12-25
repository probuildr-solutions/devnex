// State and actions for API Studio. The stream itself belongs to App and is shared with queries.
import { GLOBALS_ID } from '../../../../packages/contracts/http.ts'
import { confirmAction } from './confirm.tsx'
import { useCallback, useEffect, useState } from 'react'
import type { Environment, RequestSpec, SavedRequest, SocketEvent } from '../../../../packages/contracts/http.ts'
import { TARGETS, toCode, type Target } from '../../../../packages/core/codegen.ts'
import { parseCurl, toCurl } from '../../../../packages/core/curl.ts'
import { api } from './api.ts'
import { emptyDraft, fromSpec, toSpec, type HttpDraft } from './http-draft.ts'
import type { HttpRun } from './HttpRunCard.tsx'
import { isSocketUrl, type SocketRun } from './socket-run.ts'

export function useApiStudio({ say, add, update, onSocket }: {
  say(text: string, bad?: boolean): void
  add(run: HttpRun | SocketRun): void
  update(id: string, change: Partial<HttpRun> | Partial<SocketRun>, onlyIfStatus?: string): void
  onSocket(events: SocketEvent[]): void
}) {
  const [draft, setDraft] = useState<HttpDraft>(emptyDraft)
  const [requests, setRequests] = useState<SavedRequest[]>([])
  const [stored, setEnvironments] = useState<Environment[]>([])
  const environments = stored.filter((e) => e.id !== GLOBALS_ID)
  const globals = stored.find((e) => e.id === GLOBALS_ID)
  // The request being worked on. A new one has its id already, so saving it keeps the calls made before.
  const [thread, setThread] = useState<string>(() => crypto.randomUUID())
  /** Requests that were left without being saved. They last as long as the app is open. */
  const [unsaved, setUnsaved] = useState<{ id: string; draft: HttpDraft }[]>([])
  const [sending, setSending] = useState(0)
  const environment = environments.find((e) => e.id === draft.environmentId)

  const fail = useCallback((e: Error) => say(e.message, true), [say])
  const reload = useCallback(() => {
    api.listRequests().then(setRequests, fail)
    api.listEnvironments().then(setEnvironments, fail)
  }, [fail])
  useEffect(reload, [reload])
  useEffect(() => api.onSocketEvents(onSocket), [onSocket])

  const own = environment?.variables ?? []
  const socket = isSocketUrl(draft.url, [...own, ...(globals?.variables.filter((g) => !own.some((v) => v.name === g.name)) ?? [])])

  const connect = async () => {
    const id = crypto.randomUUID()
    const request = toSpec(draft)
    add({
      kind: 'ws', id, thread, request, environmentName: environment?.name,
      startedAt: Date.now(), status: 'connecting',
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

  /** Each request has its own environment. A saved one keeps the choice at once, without saving other edits. */
  const selectEnvironment = (id?: string) => {
    change({ environmentId: id })
    const saved = requests.find((r) => r.id === draft.savedId)
    if (saved) api.saveRequest({ ...saved, environmentId: id }).then(reload, fail)
  }

  const change = (patch: Partial<HttpDraft>) => setDraft((d) => ({ ...d, ...patch }))

  /** A pasted curl command replaces the request being edited, keeping its saved name. */
  const importCurl = (text: string) => {
    try {
      const { request, ignored } = parseCurl(text)
      setDraft((d) => ({ ...fromSpec(request), savedId: d.savedId, name: d.name, collection: d.collection, environmentId: d.environmentId }))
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
      kind: 'http', id, thread, request, environmentName: environment?.name,
      startedAt: Date.now(), status: 'running',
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

  const copyAs = (target: Target) => {
    try {
      const code = toCode(target, toSpec(draft))
      api.copyText(code).then(() => say(`Copied as ${TARGETS[target]}. {{variables}} are not filled in.`), fail)
    } catch (e) {
      fail(e as Error)
    }
  }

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
      .saveRequest({ id: draft.savedId ?? thread, name: draft.name, collection: draft.collection, request: toSpec(draft), environmentId: environment?.id })
      .then((saved) => {
        change({ savedId: saved.id })
        say(`Saved ${saved.name}`)
        reload()
      }, fail)

  /** Before moving to another request: one that was never saved is set aside, not lost. */
  const leave = () => {
    if (!draft.savedId && draft.url.trim()) setUnsaved((all) => [...all.filter((u) => u.id !== thread), { id: thread, draft }])
  }
  const startNew = () => {
    setThread(crypto.randomUUID())
    setDraft(emptyDraft)
  }
  const goTo = (id: string, next: HttpDraft) => {
    if (id === thread) return setDraft(next)
    leave()
    setThread(id)
    setDraft(next)
    setUnsaved((all) => all.filter((u) => u.id !== id))
  }

  const remove = async (saved: SavedRequest) => {
    if (!(await confirmAction(`Delete the saved request "${saved.name}" and its calls?`))) return
    api.deleteRequest(saved.id).then(() => {
      if (thread === saved.id) startNew()
      reload()
    }, fail)
  }

  return {
    importCollection, exportCollection, copyAs,
    draft, socket, change, importCurl, send, save, copyCurl, copyDraft: () => copyCurl(toSpec(draft)), remove, requests, environments, globals, environment, selectEnvironment, reload,
    busy: !socket && sending > 0,
    thread,
    unsaved: unsaved.filter((u) => !requests.some((r) => r.id === u.id)),
    open: (saved: SavedRequest) => goTo(saved.id, fromSpec(saved.request, saved)),
    resume: (id: string) => { const found = unsaved.find((u) => u.id === id); if (found) goTo(id, found.draft) },
    discard: (id: string) => setUnsaved((all) => all.filter((u) => u.id !== id)),
    /** Loads a request from a card, without leaving the one being worked on. */
    reuse: (request: RequestSpec) => setDraft((d) => ({ ...fromSpec(request), savedId: d.savedId, name: d.name, collection: d.collection, environmentId: d.environmentId })),
    cancel: (id: string) => void api.cancelHttp(id).catch(fail),
    sendMessage: (sessionId: string, data: string) =>
      api.sendSocket({ sessionId, data }).then(() => true, (e: Error) => (fail(e), false)),
    disconnect: (id: string) => void api.closeSocket(id).catch(fail),
    clear: () => { leave(); startNew() },
  }
}

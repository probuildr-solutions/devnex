// State and actions for API Studio. The stream itself belongs to App and is shared with queries.
import { useCallback, useEffect, useState } from 'react'
import type { Environment, HttpHistoryEntry, RequestSpec, SavedRequest } from '../../../../packages/contracts/http.ts'
import { api } from './api.ts'
import { emptyDraft, fromSpec, toSpec, type HttpDraft } from './http-draft.ts'
import type { HttpRun } from './HttpRunCard.tsx'
import { hueFor } from './hue.ts'

export function useApiStudio({ say, add, update }: {
  say(text: string, bad?: boolean): void
  add(run: HttpRun): void
  update(id: string, change: Partial<HttpRun>): void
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

  const selectEnvironment = (id?: string) => {
    setEnvironmentId(id)
    if (id) localStorage.setItem('environment', id)
    else localStorage.removeItem('environment')
  }

  const change = (patch: Partial<HttpDraft>) => setDraft((d) => ({ ...d, ...patch }))

  const send = async () => {
    if (!draft.url.trim() || sending) return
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
    } catch (e) {
      update(id, { status: 'error', error: (e as Error).message })
    } finally {
      setSending((n) => n - 1)
    }
  }

  const save = () =>
    api
      .saveRequest({ id: draft.savedId, name: draft.name, collection: draft.collection, request: toSpec(draft) })
      .then((saved) => {
        change({ savedId: saved.id })
        say(`Saved ${saved.name}`)
        reload()
      }, fail)

  const remove = (saved: SavedRequest) => {
    if (!window.confirm(`Delete the saved request "${saved.name}"?`)) return
    api.deleteRequest(saved.id).then(() => {
      if (draft.savedId === saved.id) change({ savedId: undefined })
      reload()
    }, fail)
  }

  return {
    draft, change, send, save, remove, requests, environments, environment, selectEnvironment, reload,
    busy: sending > 0,
    history,
    closeHistory: () => setHistory(undefined),
    toggleHistory: () => (history ? setHistory(undefined) : void api.httpHistory().then(setHistory, fail)),
    reuse: (request: RequestSpec, saved?: SavedRequest) => {
      setDraft(fromSpec(request, saved))
      setHistory(undefined)
    },
    cancel: (id: string) => void api.cancelHttp(id).catch(fail),
    clear: () => setDraft(emptyDraft),
  }
}

// API Studio services: variables, secrets, saved requests and history.
import { randomUUID } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { fromCollection, toCollection } from '../../../packages/core/collection.ts'
import { z } from 'zod'
import {
  EnvironmentInput, SavedRequestInput, SendInput, SocketOpenInput, SocketSendInput,
  type Environment, type HttpHistoryEntry, type HttpResponseData, type RequestSpec, type SavedRequest,
} from '../../../packages/contracts/http.ts'
import type { DevNexApi } from '../../../packages/contracts/ipc.ts'
import type { JsonStore } from '../../../packages/core/profile-store.ts'
import type { Vault } from '../../../packages/core/vault.ts'

export interface ApiDeps {
  requests: JsonStore<SavedRequest[]>
  environments: JsonStore<Environment[]>
  httpHistory: JsonStore<HttpHistoryEntry[]>
  vault: Vault
  http: { call<T>(method: string, params: unknown): Promise<T> }
  /** File dialogs; each resolves to null when cancelled. */
  files: { pickImport(): Promise<string | null>; pickExport(name: string): Promise<string | null> }
}

type ApiMethods = Pick<DevNexApi,
  'sendHttp' | 'cancelHttp' | 'openSocket' | 'sendSocket' | 'closeSocket' | 'listRequests' | 'saveRequest' | 'deleteRequest' | 'importCollection' | 'exportCollection' |
  'listEnvironments' | 'saveEnvironment' | 'deleteEnvironment' | 'httpHistory'>

const secretKey = (environment: string, name: string) => `env:${environment}:${name}`
const SENSITIVE_HEADER = /^(authorization|proxy-authorization|cookie)$|api[-_]?key|token|secret/i
/** True when a value holds no literal text beyond variables, optionally after a scheme word. */
const onlyVariables = (value: string) => /^\s*((Bearer|Basic|Token)\s+)?(\{\{[^{}]+\}\}\s*)*$/i.test(value)

/** What is safe to write to disk: literal credentials are blanked, {{variables}} are kept. */
export function scrub(request: RequestSpec): RequestSpec {
  const keep = (value: string) => (onlyVariables(value) ? value : '')
  const { auth } = request
  return {
    ...request,
    headers: request.headers.map(([n, v]) => [n, SENSITIVE_HEADER.test(n) ? keep(v) : v]),
    auth:
      auth.type === 'bearer' ? { ...auth, token: keep(auth.token) }
      : auth.type === 'basic' ? { ...auth, password: keep(auth.password) }
      : auth.type === 'apikey' ? { ...auth, value: keep(auth.value) }
      : auth,
  }
}

/** Replaces {{name}} and builds what goes on the wire. */
export function resolve(request: RequestSpec, lookup: (name: string) => string | undefined) {
  const missing = new Set<string>()
  const fill = (text: string) =>
    text.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_.-]*)\s*\}\}/g, (all, name: string) => {
      const value = lookup(name)
      if (value === undefined) missing.add(name)
      return value ?? all
    })

  const headers: [string, string][] = request.headers
    .filter(([n]) => n.trim())
    .map(([n, v]) => [fill(n.trim()), fill(v)])
  const has = (name: string) => headers.some(([n]) => n.toLowerCase() === name)
  const { auth } = request
  if ((auth.type === 'bearer' || auth.type === 'basic') && !has('authorization')) {
    const value = auth.type === 'bearer'
      ? `Bearer ${fill(auth.token)}`
      : `Basic ${Buffer.from(`${fill(auth.username)}:${fill(auth.password)}`, 'utf8').toString('base64')}`
    headers.push(['Authorization', value])
  }
  if (auth.type === 'apikey' && auth.in === 'header' && !has(auth.name.trim().toLowerCase())) {
    headers.push([fill(auth.name.trim()), fill(auth.value)])
  }
  const types = { json: 'application/json', text: 'text/plain; charset=utf-8', form: 'application/x-www-form-urlencoded' }
  if (request.bodyType !== 'none' && !has('content-type')) headers.push(['Content-Type', types[request.bodyType]])

  let url = fill(request.url.trim())
  if (auth.type === 'apikey' && auth.in === 'query') {
    const [path = '', ...fragment] = url.split('#')
    const pair = `${encodeURIComponent(fill(auth.name.trim()))}=${encodeURIComponent(fill(auth.value))}`
    url = `${path}${path.includes('?') ? '&' : '?'}${pair}${fragment.length ? `#${fragment.join('#')}` : ''}`
  }

  const wire = {
    method: request.method,
    url,
    headers,
    body: request.bodyType === 'none' ? undefined : fill(request.body),
    followRedirects: request.followRedirects,
    verifyTls: request.verifyTls,
  }
  if (missing.size) throw new Error(`No value for ${[...missing].join(', ')} in the selected environment`)
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(wire.url)) wire.url = `http://${wire.url}`
  return wire
}

/** Every secret variable of every environment. */
export function secretValues(environments: JsonStore<Environment[]>, vault: Vault): string[] {
  return environments.get().flatMap((e) =>
    e.variables.filter((v) => v.secret).flatMap((v) => vault.get(secretKey(e.id, v.name)) ?? []))
}

export function createApiServices({ requests, environments, httpHistory, vault, http, files }: ApiDeps): ApiMethods {
  const environment = (id: string): Environment => {
    const found = environments.get().find((e) => e.id === id)
    if (!found) throw new Error('Unknown environment')
    return found
  }

  const wireFor = (request: RequestSpec, environmentId?: string) => {
    const env = environmentId ? environment(environmentId) : undefined
    return resolve(request, (name) => {
      const variable = env?.variables.find((v) => v.name === name)
      if (!variable) return undefined
      return variable.secret ? (vault.get(secretKey(env!.id, name)) ?? undefined) : variable.value
    })
  }
  /** Call when the request starts. History keeps the template, so filled-in secrets never reach it. */
  const recorder = (request: RequestSpec) => {
    const started = Date.now()
    return (status?: number) =>
      httpHistory.set(
        [{ at: new Date(started).toISOString(), request: scrub(request), status, durationMs: Date.now() - started },
          ...httpHistory.get()].slice(0, 200),
      )
  }

  return {
    async openSocket(input) {
      const { sessionId, environmentId, request } = SocketOpenInput.parse(input)
      const { url, headers, verifyTls } = wireFor({ ...request, bodyType: 'none' }, environmentId)
      const record = recorder(request)
      try {
        const opened = await http.call<{ protocol: string }>('openSocket', { sessionId, options: { url, headers, verifyTls } })
        record(101)
        return opened
      } catch (error) {
        record()
        throw error
      }
    },
    async sendSocket(input) {
      await http.call('sendSocket', SocketSendInput.parse(input))
    },
    async closeSocket(id) {
      await http.call('closeSocket', { sessionId: z.uuid().parse(id) })
    },
    async sendHttp(input) {
      const { executionId, environmentId, request } = SendInput.parse(input)
      const wire = wireFor(request, environmentId)
      const record = recorder(request)
      try {
        const response = await http.call<HttpResponseData>('send', { executionId, request: wire })
        record(response.status)
        return response
      } catch (error) {
        record()
        throw error
      }
    },
    async cancelHttp(id) {
      await http.call('cancel', { executionId: z.uuid().parse(id) })
    },

    async listRequests() {
      return requests.get()
    },
    async saveRequest(input) {
      const { id, request, ...fields } = SavedRequestInput.parse(input)
      const saved: SavedRequest = { ...fields, id: id ?? randomUUID(), request: scrub(request) }
      requests.set([...requests.get().filter((r) => r.id !== saved.id), saved])
      return saved
    },
    async importCollection() {
      const path = await files.pickImport()
      if (!path) return null
      if ((await stat(path)).size > 5_000_000) throw new Error('That file is larger than 5 MB')
      const read = fromCollection(await readFile(path, 'utf8'))
      // An import never replaces what is already saved: a taken name gets a number.
      const taken = new Set(requests.get().map((r) => r.collection.split(' / ')[0]))
      let root = read.collection
      for (let n = 2; taken.has(root); n++) root = `${read.collection.slice(0, 120)} (${n})`
      let blanked = 0
      const added = read.requests.map((input): SavedRequest => {
        const { collection = '', name, request } = SavedRequestInput.parse(input)
        const safe = scrub(request)
        if (JSON.stringify(safe) !== JSON.stringify(request)) blanked++
        return { id: randomUUID(), collection: `${root}${collection.slice(read.collection.length)}`.slice(0, 128), name, request: safe }
      })
      requests.set([...requests.get(), ...added])
      return { imported: added.length, blanked, notes: read.notes }
    },
    async exportCollection(raw) {
      const collection = z.string().max(128).parse(raw)
      const chosen = requests.get().filter((r) => r.collection === collection).sort((a, b) => a.name.localeCompare(b.name))
      if (!chosen.length) throw new Error('There is nothing in that collection')
      const name = collection || 'Unfiled'
      const path = await files.pickExport(name.replace(/[^\w.-]+/g, '-'))
      if (!path) return null
      await writeFile(path, toCollection(name, chosen), 'utf8')
      return chosen.length
    },
    async deleteRequest(id) {
      requests.set(requests.get().filter((r) => r.id !== z.uuid().parse(id)))
    },

    async listEnvironments() {
      return environments.get()
    },
    async saveEnvironment(input) {
      const { id: given, name, variables } = EnvironmentInput.parse(input)
      const existing = given ? environment(given) : undefined
      const id = existing?.id ?? randomUUID()
      if (new Set(variables.map((v) => v.name)).size !== variables.length) {
        throw new Error('Variable names must be unique')
      }
      const wasSecret = new Set(existing?.variables.filter((v) => v.secret).map((v) => v.name))
      for (const variable of variables) {
        if (variable.secret && variable.value) vault.set(secretKey(id, variable.name), variable.value)
      }
      // Drop secrets that were removed, renamed or made public.
      for (const old of wasSecret) {
        if (!variables.some((v) => v.name === old && v.secret)) vault.delete(secretKey(id, old))
      }
      const saved: Environment = {
        id, name,
        variables: variables.map((v) => ({ ...v, value: v.secret ? '' : v.value })),
      }
      environments.set(
        existing ? environments.get().map((e) => (e.id === id ? saved : e)) : [...environments.get(), saved],
      )
      return saved
    },
    async deleteEnvironment(raw) {
      const found = environment(z.uuid().parse(raw))
      for (const v of found.variables) if (v.secret) vault.delete(secretKey(found.id, v.name))
      environments.set(environments.get().filter((e) => e.id !== found.id))
    },
    async httpHistory() {
      return httpHistory.get()
    },
  }
}

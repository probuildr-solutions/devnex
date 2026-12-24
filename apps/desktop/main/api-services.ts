// API Studio services: variables, secrets, saved requests and history.
import { randomUUID } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { extract } from '../../../packages/core/assertions.ts'
import { toCollection } from '../../../packages/core/collection.ts'
import { fromFile } from '../../../packages/core/openapi.ts'
import { z } from 'zod'
import {
  EnvironmentInput, SavedRequestInput, SendInput, SocketOpenInput, SocketSendInput,
  type Environment, type HttpHistoryEntry, type HttpResponseData, type RequestSpec, type SavedRequest,
} from '../../../packages/contracts/http.ts'
import type { DevNexApi } from '../../../packages/contracts/ipc.ts'
import type { JsonStore } from '../../../packages/core/profile-store.ts'
import type { Vault } from '../../../packages/core/vault.ts'
import type { OAuth, OAuthSettings } from './oauth.ts'

export interface ApiDeps {
  requests: JsonStore<SavedRequest[]>
  environments: JsonStore<Environment[]>
  httpHistory: JsonStore<HttpHistoryEntry[]>
  vault: Vault
  http: { call<T>(method: string, params: unknown): Promise<T> }
  oauth: OAuth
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
      : auth.type === 'oauth2' ? { ...auth, clientSecret: keep(auth.clientSecret) }
      : auth,
  }
}

function filler(lookup: (name: string) => string | undefined) {
  const missing = new Set<string>()
  const fill = (text: string) =>
    text.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_.-]*)\s*\}\}/g, (all, name: string) => {
      const value = lookup(name)
      if (value === undefined) missing.add(name)
      return value ?? all
    })
  return { fill, missing }
}
const noValue = (missing: Set<string>) => new Error(`No value for ${[...missing].join(', ')} in the selected environment`)

/** Replaces {{name}} and builds what goes on the wire. */
export function resolve(request: RequestSpec, lookup: (name: string) => string | undefined) {
  const { fill, missing } = filler(lookup)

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
  if (missing.size) throw noValue(missing)
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(wire.url)) wire.url = `http://${wire.url}`
  return wire
}

/** Every secret variable of every environment. */
export function secretValues(environments: JsonStore<Environment[]>, vault: Vault): string[] {
  return environments.get().flatMap((e) =>
    e.variables.filter((v) => v.secret).flatMap((v) => vault.get(secretKey(e.id, v.name)) ?? []))
}

export function createApiServices({ requests, environments, httpHistory, vault, http, files, oauth }: ApiDeps): ApiMethods {
  const environment = (id: string): Environment => {
    const found = environments.get().find((e) => e.id === id)
    if (!found) throw new Error('Unknown environment')
    return found
  }

  /** Requests waiting on a sign-in, so that Cancel reaches them. */
  const signingIn = new Map<string, AbortController>()

  const wireFor = async (request: RequestSpec, environmentId?: string, signal?: AbortSignal) => {
    const env = environmentId ? environment(environmentId) : undefined
    const lookup = (name: string) => {
      const variable = env?.variables.find((v) => v.name === name)
      if (!variable) return undefined
      return variable.secret ? (vault.get(secretKey(env!.id, name)) ?? undefined) : variable.value
    }
    const { auth } = request
    if (auth.type !== 'oauth2') return { ...resolve(request, lookup), token: undefined }
    const wire = resolve({ ...request, auth: { type: 'none' } }, lookup)
    // A header you set yourself wins, as for the other kinds of auth.
    if (wire.headers.some(([n]) => n.toLowerCase() === 'authorization')) return { ...wire, token: undefined }
    const { fill, missing } = filler(lookup)
    const settings: OAuthSettings = {
      ...auth,
      tokenUrl: fill(auth.tokenUrl.trim()), authUrl: fill(auth.authUrl.trim()), scope: fill(auth.scope),
      clientId: fill(auth.clientId), clientSecret: fill(auth.clientSecret),
    }
    if (missing.size) throw noValue(missing)
    const token = await oauth.token(settings, { verifyTls: request.verifyTls, signal })
    wire.headers.push(['Authorization', `Bearer ${token}`])
    return { ...wire, token }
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

  /** Saves values from a response into the environment. A variable it creates is a secret one. */
  const capture = (request: RequestSpec, response: HttpResponseData, environmentId?: string) => {
    const found = extract(request.captures, response)
    const env = environmentId ? environment(environmentId) : undefined
    const refuse = !env ? 'no environment is selected' : response.status >= 400 ? `the response was ${response.status}` : undefined
    if (refuse) return found.map(({ name }) => ({ name, ok: false, detail: refuse }))
    const variables = [...env!.variables]
    const outcomes = found.map(({ name, value, detail }) => {
      if (value === undefined) return { name, ok: false, detail }
      if (value.length > 16_384) return { name, ok: false, detail: 'the value is too long' }
      const at = variables.findIndex((v) => v.name === name)
      if (at < 0 && variables.length >= 200) return { name, ok: false, detail: 'the environment is full' }
      const secret = variables[at]?.secret ?? true
      if (secret) vault.set(secretKey(env!.id, name), value)
      variables[at < 0 ? variables.length : at] = { name, value: secret ? '' : value, secret }
      return { name, ok: true }
    })
    environments.set(environments.get().map((e) => (e.id === env!.id ? { ...e, variables } : e)))
    return outcomes
  }

  return {
    async openSocket(input) {
      const { sessionId, environmentId, request } = SocketOpenInput.parse(input)
      const { url, headers, verifyTls } = await wireFor({ ...request, bodyType: 'none' }, environmentId)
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
      const controller = new AbortController()
      signingIn.set(executionId, controller)
      const { token, ...wire } = await wireFor(request, environmentId, controller.signal).finally(() => signingIn.delete(executionId))
      const record = recorder(request)
      try {
        const response = await http.call<HttpResponseData>('send', { executionId, request: wire })
        record(response.status)
        if (token && response.status === 401) oauth.forget(token)
        return request.captures.length ? { ...response, captured: capture(request, response, environmentId) } : response
      } catch (error) {
        record()
        throw error
      }
    },
    async cancelHttp(id) {
      const executionId = z.uuid().parse(id)
      signingIn.get(executionId)?.abort()
      await http.call('cancel', { executionId })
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
      const read = fromFile(await readFile(path, 'utf8'))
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

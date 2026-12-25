import { randomUUID } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeFileSync } from 'node:fs'
import { createApiServices } from '../../apps/desktop/main/api-services.ts'
import { GLOBALS_ID, RequestSpec, type Environment, type StoredCall, type SavedRequest } from '../../packages/contracts/http.ts'
import { JsonStore } from '../../packages/core/profile-store.ts'

let dir: string
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'devnex-api-'))))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function setup() {
  const secrets = new Map<string, string>()
  const sent: any[] = []
  const store = (id: string) => new JsonStore<StoredCall[]>(join(dir, `calls-${id}.json`), [])
  const services = createApiServices({
    requests: new JsonStore<SavedRequest[]>(join(dir, 'requests.json'), []),
    environments: new JsonStore<Environment[]>(join(dir, 'environments.json'), []),
    calls: {
      get: (id) => store(id).get(),
      set: (id, list) => store(id).set(list),
      remove: (id) => rmSync(join(dir, `calls-${id}.json`), { force: true }),
    },
    vault: { set: (k, v) => void secrets.set(k, v), get: (k) => secrets.get(k) ?? null, delete: (k) => void secrets.delete(k) },
    http: { call: async <T>(_m: string, params: unknown) => (sent.push(params), { status: 200, headers: [], body: '{"id":"CAPTURED-VALUE","next":"next.test"}' } as T) },
    oauth: { token: async (s, o) => (sent.push({ oauth: s, ...o }), 'ISSUED-TOKEN'), forget: () => {}, issued: () => [] },
    files: { pickImport: async () => join(dir, 'in.json'), pickExport: async () => join(dir, 'out.json') },
  })
  const files = () => readdirSync(dir).filter((f) => /^(requests|environments|calls-)/.test(f)).map((f) => f.replace(/\.json$/, ''))
    .map((f) => { try { return readFileSync(join(dir, `${f}.json`), 'utf8') } catch { return '' } })
    .join()
  return { services, secrets, sent, files }
}

const executionId = '7b1f3c1a-6c1e-4c57-9a7e-0e1f2a3b4c5d'
const spec = (patch: Partial<RequestSpec>) => RequestSpec.parse({ method: 'GET', url: 'http://x', ...patch })
const environment = {
  name: 'dev',
  variables: [{ name: 'base', value: 'api.test', secret: false }, { name: 'token', value: 'T0PSECRET', secret: true }],
}

describe('API services', () => {
  it('falls back to a global variable, which an environment can override', async () => {
    const { services, sent } = setup()
    await services.saveEnvironment({ id: GLOBALS_ID, name: 'ignored', variables: [{ name: 'base', value: 'http://global', secret: false }, { name: 'key', value: 'gsecret', secret: true }] })
    const env = await services.saveEnvironment({ name: 'Dev', variables: [{ name: 'base', value: 'http://dev', secret: false }] })
    const request = spec({ url: '{{base}}/x', headers: [['X-K', '{{key}}']] })
    await services.sendHttp({ executionId: randomUUID(), request })
    await services.sendHttp({ executionId: randomUUID(), environmentId: env.id, request })
    expect(sent.map((w) => w.request.url)).toEqual(['http://global/x', 'http://dev/x'])
    expect(sent[1].request.headers).toContainEqual(['X-K', 'gsecret'])
    expect((await services.listEnvironments()).find((e) => e.id === GLOBALS_ID)).toMatchObject({ name: 'Globals', variables: [{ value: 'http://global' }, { value: '' }] })
  })
  it('fills variables on the way out and never writes or returns secrets', async () => {
    const { services, sent, files } = setup()
    const env = await services.saveEnvironment(environment)
    expect(env.variables[1]!.value).toBe('')
    await services.sendHttp({
      executionId, environmentId: env.id,
      request: spec({ url: '{{base}}/me', headers: [['X-Trace', '{{ base }}']], auth: { type: 'bearer', token: '{{token}}' } }),
    })
    expect(sent[0].request).toMatchObject({
      url: 'http://api.test/me',
      headers: [['X-Trace', 'api.test'], ['Authorization', 'Bearer T0PSECRET']],
    })
    expect(files()).not.toContain('T0PSECRET')
  })

  it('blanks typed-in credentials in saved requests', async () => {
    const { services, sent, files } = setup()
    const request = spec({
      headers: [['Authorization', 'Bearer literal-1'], ['X-API-Key', 'literal-2'], ['Cookie', '{{cookie}}']],
      auth: { type: 'basic', username: 'ada', password: 'literal-3' },
    })
    const saved = await services.saveRequest({ name: 'me', request })
    expect(saved.request.headers).toEqual([['Authorization', ''], ['X-API-Key', ''], ['Cookie', '{{cookie}}']])
    await services.sendHttp({ executionId, request: { ...request, headers: [['X-API-Key', 'literal-2']] } })
    expect(sent[0].request.headers[0]).toEqual(['X-API-Key', 'literal-2'])
    expect(files()).not.toMatch(/literal-/)
  })

  it('keeps a saved request\'s calls, without credentials, until the request is deleted', async () => {
    const { services, files } = setup()
    const env = await services.saveEnvironment(environment)
    const request = spec({ auth: { type: 'bearer', token: 'typed-literal' }, assertions: [{ type: 'body', target: '', op: 'contains', value: 'sent T0PSEC' }] })
    const call = {
      kind: 'http' as const, id: executionId, request, startedAt: 1, status: 'done' as const,
      response: {
        status: 200, statusText: 'OK', httpVersion: '1.1', headers: [['Set-Cookie', 'sid=literal-cookie'], ['X-Echo', 'T0PSECRET']] as [string, string][],
        body: 'you sent T0PSECRET', bodyBytes: 18, truncated: false, durationMs: 1, firstByteMs: 1, finalUrl: 'http://x', redirects: 0, secure: false,
      },
    }
    const id = 'a1b2c3d4-1111-4222-8333-444455556666'
    await services.keepCall({ requestId: id, call })
    expect(await services.requestCalls(id)).toEqual([])
    await services.saveRequest({ id, name: 'me', request })
    await services.keepCall({ requestId: id, call })
    await services.keepCall({ requestId: id, call })
    expect(await services.requestCalls(id)).toHaveLength(1)
    // Judged on what arrived, although what is kept has the secret masked.
    expect((await services.requestCalls(id))[0]).toMatchObject({ checks: [{ ok: true }] })
    expect(env.id).toBeTruthy()
    expect(files()).not.toMatch(/T0PSECRET|typed-literal|literal-cookie/)
    await services.dropCall({ requestId: id, callId: executionId })
    expect(await services.requestCalls(id)).toEqual([])
    await services.keepCall({ requestId: id, call })
    await services.deleteRequest(id)
    expect(await services.requestCalls(id)).toEqual([])
  })

  it('names variables that have no value', async () => {
    const { services } = setup()
    await expect(services.sendHttp({ executionId, request: spec({ url: '{{host}}/{{id}}' }) })).rejects.toThrow('host, id')
  })

  it('keeps, replaces and removes stored secrets', async () => {
    const { services, secrets } = setup()
    const env = await services.saveEnvironment(environment)
    const key = `env:${env.id}:token`
    await services.saveEnvironment({ ...env })
    expect(secrets.get(key)).toBe('T0PSECRET')
    await services.saveEnvironment({ ...env, variables: [] })
    expect(secrets.has(key)).toBe(false)
  })

  it('sends an API key in a header or in the query, filled in and not stored', async () => {
    const { services, sent, files } = setup()
    const env = await services.saveEnvironment(environment)
    const send = (request: RequestSpec) => services.sendHttp({ executionId, environmentId: env.id, request })
    await send(spec({ url: '{{base}}/a#top', auth: { type: 'apikey', name: 'X-Api-Key', value: '{{token}}', in: 'header' } }))
    await send(spec({ url: '{{base}}/a?x=1#top', auth: { type: 'apikey', name: 'api key', value: '{{token}}', in: 'query' } }))
    await send(spec({ url: '{{base}}/a', headers: [['x-api-key', 'mine']], auth: { type: 'apikey', name: 'X-Api-Key', value: 'other', in: 'header' } }))
    expect(sent[0].request.headers).toEqual([['X-Api-Key', 'T0PSECRET']])
    expect(sent[0].request.url).toBe('http://api.test/a#top')
    expect(sent[1].request.url).toBe('http://api.test/a?x=1&api%20key=T0PSECRET#top')
    expect(sent[2].request.headers).toEqual([['x-api-key', 'mine']])

    await services.saveRequest({ name: 'k', request: spec({ auth: { type: 'apikey', name: 'k', value: 'LITERAL-KEY', in: 'query' } }) })
    await services.saveRequest({ name: 'v', request: spec({ auth: { type: 'apikey', name: 'k', value: '{{token}}', in: 'query' } }) })
    expect(files()).not.toContain('LITERAL-KEY')
    expect(files()).not.toContain('T0PSECRET')
    expect((await services.listRequests()).map((r) => (r.request.auth as { value: string }).value)).toEqual(['', '{{token}}'])
  })

  it('imports beside what is saved, blanking typed-in secrets', async () => {
    const { services, files } = setup()
    await services.saveRequest({ collection: 'Shop', name: 'Mine', request: spec({}) })
    writeFileSync(join(dir, 'in.json'), JSON.stringify({
      info: { name: 'Shop', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
      item: [{ name: 'Admin', item: [{ name: 'Users', request: { url: 'http://x', auth: { type: 'bearer', bearer: [{ key: 'token', value: 'LITERAL-TOKEN' }] } } }] }],
    }))
    expect(await services.importCollection()).toEqual({ imported: 1, blanked: 1, notes: [] })
    expect((await services.listRequests()).map((r) => r.collection)).toEqual(['Shop', 'Shop (2) / Admin'])
    expect(files()).not.toContain('LITERAL-TOKEN')
    expect(await services.exportCollection('Shop')).toBe(1)
    expect(readFileSync(join(dir, 'out.json'), 'utf8')).toContain('"Mine"')
  })

  it('fills in OAuth settings, sends the token and keeps it and the secret off disk', async () => {
    const { services, sent, files } = setup()
    const env = await services.saveEnvironment(environment)
    const auth = { type: 'oauth2' as const, grant: 'client_credentials' as const, tokenUrl: 'https://{{base}}/token', clientId: 'app', clientSecret: '{{token}}' }
    await services.sendHttp({ executionId, environmentId: env.id, request: spec({ auth: spec({ auth: auth as never }).auth }) })
    expect(sent[0].oauth).toMatchObject({ tokenUrl: 'https://api.test/token', clientSecret: 'T0PSECRET' })
    expect(sent[1].request.headers).toContainEqual(['Authorization', 'Bearer ISSUED-TOKEN'])
    await services.saveRequest({ name: 'Typed', request: spec({ auth: spec({ auth: { ...auth, clientSecret: 'TYPED-SECRET' } as never }).auth }) })
    for (const secret of ['T0PSECRET', 'ISSUED-TOKEN', 'TYPED-SECRET']) expect(files()).not.toContain(secret)
  })

  it('saves response values as variables, secret by default, for the next request', async () => {
    const { services, sent, files } = setup()
    const env = await services.saveEnvironment(environment)
    const captures = [
      { name: 'session', from: 'json' as const, target: '$.id' },
      { name: 'base', from: 'json' as const, target: '$.next' },
      { name: 'gone', from: 'header' as const, target: 'x-none' },
    ]
    const request = spec({ captures } as never)
    const send = () => services.sendHttp({ executionId, environmentId: env.id, request })
    const first = await send()
    expect(first.captured?.map((c) => c.ok)).toEqual([true, true, false])
    const after = (await services.listEnvironments())[0]!.variables
    expect(after.find((v) => v.name === 'session')).toEqual({ name: 'session', value: '', secret: true })
    // A variable that already exists keeps its own setting.
    expect(after.find((v) => v.name === 'base')).toEqual({ name: 'base', value: 'next.test', secret: false })
    expect(files()).not.toContain('CAPTURED-VALUE')
    await services.sendHttp({ executionId, environmentId: env.id, request: spec({ url: 'https://x.test/{{session}}' } as never) })
    expect(sent.at(-1).request.url).toBe('https://x.test/CAPTURED-VALUE')
    const without = await services.sendHttp({ executionId, request: spec({ url: 'https://x.test', headers: [], auth: { type: 'none' }, captures } as never) })
    expect(without.captured?.[0]).toMatchObject({ ok: false, detail: 'no environment is selected' })
  })
})

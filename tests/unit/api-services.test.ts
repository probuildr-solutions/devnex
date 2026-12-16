import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApiServices } from '../../apps/desktop/main/api-services.ts'
import { RequestSpec, type Environment, type HttpHistoryEntry, type SavedRequest } from '../../packages/contracts/http.ts'
import { JsonStore } from '../../packages/core/profile-store.ts'
import { WindowsVault } from '../../packages/core/vault.ts'

let dir: string
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'devnex-api-'))))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function setup() {
  const secrets = new Map<string, string>()
  const sent: any[] = []
  const services = createApiServices({
    requests: new JsonStore<SavedRequest[]>(join(dir, 'requests.json'), []),
    environments: new JsonStore<Environment[]>(join(dir, 'environments.json'), []),
    httpHistory: new JsonStore<HttpHistoryEntry[]>(join(dir, 'http-history.json'), []),
    vault: { set: (k, v) => void secrets.set(k, v), get: (k) => secrets.get(k) ?? null, delete: (k) => void secrets.delete(k) },
    http: { call: async <T>(_m: string, params: unknown) => (sent.push(params), { status: 200 } as T) },
  })
  const files = () => ['requests', 'environments', 'http-history']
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

  it('blanks typed-in credentials in saved requests and history', async () => {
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
})

describe.runIf(process.platform === 'win32')('long secrets in Credential Manager', () => {
  it('splits and rejoins them, and shrinks cleanly', () => {
    const vault = new WindowsVault(`DevNexTest-long-${process.pid}`)
    const long = 'é'.repeat(4000)
    try {
      vault.set('k', long)
      expect(vault.get('k')).toBe(long)
      vault.set('k', 'short')
      expect(vault.get('k')).toBe('short')
    } finally {
      vault.delete('k')
    }
    expect(vault.get('k')).toBeNull()
  })
})

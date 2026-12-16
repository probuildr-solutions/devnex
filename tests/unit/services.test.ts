import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createServices } from '../../apps/desktop/main/services.ts'
import { destructiveReason } from '../../packages/contracts/sql-safety.ts'
import type { HistoryEntry, Profile } from '../../packages/contracts/ipc.ts'
import { JsonStore } from '../../packages/core/profile-store.ts'
import { CipherVault, WindowsVault } from '../../packages/core/vault.ts'

let dir: string
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'devnex-test-'))))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function setup(confirmAnswer = true) {
  const secrets = new Map<string, string>()
  const calls: { method: string; params: any }[] = []
  const profiles = new JsonStore<Profile[]>(join(dir, 'connections.json'), [])
  const services = createServices({
    profiles,
    forwarder: {
      open: async (serverId, forwardId, spec) => (calls.push({ method: 'forward', params: { serverId, forwardId, spec } }), { port: 40_000 }),
      close: async () => {},
    },
    history: new JsonStore<HistoryEntry[]>(join(dir, 'history.json'), []),
    vault: {
      set: (k, v) => void secrets.set(k, v),
      get: (k) => secrets.get(k) ?? null,
      delete: (k) => void secrets.delete(k),
    },
    host: { call: async <T>(method: string, params: unknown) => (calls.push({ method, params }), {} as T) },
    confirm: async () => confirmAnswer,
  })
  return { services, secrets, calls }
}

describe('databases through an SSH tunnel', () => {
  it('connects the driver to the tunnel and keeps the real name for TLS', async () => {
    const { services, calls } = setup()
    const tunnel = '9b1f3c1a-6c1e-4c57-9a7e-0e1f2a3b4c5d'
    const { id } = await services.saveProfile({ ...input, tunnel })
    await services.connect(id)
    expect(calls.find((c) => c.method === 'forward')!.params).toMatchObject({
      serverId: tunnel, forwardId: `db:${id}`, spec: { targetHost: 'db.internal', targetPort: 3306 },
    })
    expect(calls.find((c) => c.method === 'connect')!.params.config).toMatchObject({
      host: '127.0.0.1', port: 40_000, tlsServerName: 'db.internal',
    })
    expect(calls.find((c) => c.method === 'connect')!.params.config).not.toHaveProperty('tunnel')
  })

  it('forgets the password when the route changes', async () => {
    const { services, secrets } = setup()
    const { id } = await services.saveProfile(input)
    await services.saveProfile({ ...input, id, password: undefined, tunnel: '9b1f3c1a-6c1e-4c57-9a7e-0e1f2a3b4c5d' })
    expect(secrets.size).toBe(0)
  })
})

const input = { name: 'local', host: 'db.internal', port: 3306, user: 'dev', password: 'hunter2' }
const executionId = '7b1f3c1a-6c1e-4c57-9a7e-0e1f2a3b4c5d'

describe('services', () => {
  it('keeps the password out of the profile file', async () => {
    const { services, secrets } = setup()
    const profile = await services.saveProfile(input)
    expect(secrets.get(profile.id)).toBe('hunter2')
    expect(readFileSync(join(dir, 'connections.json'), 'utf8')).not.toContain('hunter2')
  })

  it('never sends a stored password to a different server', async () => {
    const { services, secrets, calls } = setup()
    const { id } = await services.saveProfile(input)
    const { password: _, ...fields } = input
    await services.testProfile({ ...fields, id, host: 'attacker.example' })
    expect(calls.at(-1)!.params.password).toBe('')
    await services.saveProfile({ ...fields, id, host: 'attacker.example' })
    expect(secrets.has(id)).toBe(false)
  })

  it('rejects input outside the contract', async () => {
    const { services } = setup()
    await expect(services.saveProfile({ ...input, port: 99999 })).rejects.toThrow()
    await expect(services.saveProfile({ ...input, extra: 1 } as never)).rejects.toThrow()
    await expect(services.connect('../../etc')).rejects.toThrow()
  })

  it('does not run a declined destructive statement', async () => {
    const { services, calls } = setup(false)
    const { id } = await services.saveProfile(input)
    await expect(services.query({ connectionId: id, executionId, sql: 'DROP TABLE users' })).resolves.toBeNull()
    expect(calls).toHaveLength(0)
  })

  it('does not record statements that carry credentials', async () => {
    const { services } = setup()
    const { id } = await services.saveProfile(input)
    await services.query({ connectionId: id, executionId, sql: "CREATE USER a IDENTIFIED BY 'p4ss'" })
    expect(JSON.stringify(await services.history())).not.toContain('p4ss')
  })
})

describe('destructiveReason', () => {
  it.each([
    'DROP TABLE a', '  truncate a', 'DELETE FROM a', 'UPDATE a SET b = 1', 'ALTER TABLE a DROP COLUMN b',
    '-- note\nDROP DATABASE x', '/*!40000 DROP TABLE a */', "DELETE FROM a -- WHERE id = 1", "UPDATE a SET b = 'where'",
  ])('flags %s', (sql) => expect(destructiveReason(sql)).not.toBeNull())

  it.each(['SELECT 1', 'DELETE FROM a WHERE id = 1', "SELECT 'DROP TABLE a'", 'INSERT INTO a VALUES (1)'])(
    'allows %s', (sql) => expect(destructiveReason(sql)).toBeNull())
})

describe('storage', () => {
  it('preserves a corrupt file instead of overwriting it', () => {
    writeFileSync(join(dir, 'x.json'), '{oops')
    expect(new JsonStore(join(dir, 'x.json'), []).get()).toEqual([])
    expect(readdirSync(dir).some((f) => f.startsWith('x.json.corrupt-'))).toBe(true)
  })

  it('refuses to store secrets without an OS secret store', () => {
    const vault = new CipherVault(join(dir, 's.json'), {
      isAvailable: () => false,
      encrypt: (t) => Buffer.from(t),
      decrypt: (d) => d.toString(),
    })
    expect(() => vault.set('a', 'b')).toThrow(/secret store/)
  })

  it.runIf(process.platform === 'win32')('round-trips through Windows Credential Manager', () => {
    const vault = new WindowsVault(`DevNexTest-${process.pid}`)
    try {
      vault.set('k', 'pä$$ word')
      expect(vault.get('k')).toBe('pä$$ word')
    } finally {
      vault.delete('k')
    }
    expect(vault.get('k')).toBeNull()
  })
})

// Both Credential Manager tests live in this file: concurrent writes from separate test
// processes can be lost by Windows.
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

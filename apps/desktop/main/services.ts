// Application services behind the IPC surface. Inputs are validated here.
import { randomUUID } from 'node:crypto'
import {
  CancelRef, DatabaseRef, Id, ProfileInput, QueryInput, TableRef, TxInput,
  type DevNexApi, type HistoryEntry, type Profile,
} from '../../../packages/contracts/ipc.ts'
import type { QueryResult, TableDetails } from '../../../packages/contracts/driver.ts'
import { destructiveReason } from '../../../packages/contracts/sql-safety.ts'
import type { JsonStore } from '../../../packages/core/profile-store.ts'
import type { Vault } from '../../../packages/core/vault.ts'

export interface ServiceDeps {
  profiles: JsonStore<Profile[]>
  history: JsonStore<HistoryEntry[]>
  vault: Vault
  host: { call<T>(method: string, params: unknown): Promise<T> }
  confirm(message: string, detail: string): Promise<boolean>
  /** Opens a local port that reaches host:port from an SSH server. */
  forwarder: {
    open(serverId: string, forwardId: string, spec: { kind: 'local'; listenPort: 0; targetHost: string; targetPort: number }): Promise<{ port: number }>
    close(forwardId: string): Promise<void>
  }
}

type Target = Pick<Profile, 'engine' | 'host' | 'port' | 'user' | 'tls' | 'allowPublicKeyRetrieval' | 'tunnel'>

// A stored password must only ever be sent to the server it was saved for, with the same protection.
const sameTarget = (a: Target, b: Target) =>
  a.engine === b.engine && a.host === b.host && a.port === b.port && a.user === b.user && a.tls === b.tls &&
  a.allowPublicKeyRetrieval === b.allowPublicKeyRetrieval && a.tunnel === b.tunnel

export function createServices({ profiles, history, vault, host, confirm, forwarder }: ServiceDeps) {
  // Profiles saved before there was a second engine are MySQL.
  const all = (): Profile[] => profiles.get().map((p) => ({ ...p, engine: p.engine ?? 'mysql' }))

  const find = (id: string): Profile => {
    const profile = all().find((p) => p.id === id)
    if (!profile) throw new Error('Unknown connection')
    return profile
  }

  const toConfig = ({ id: _, name: __, tunnel: ___, ...rest }: Profile, password: string) => ({ ...rest, password })

  /** Points the driver at a local tunnel; certificates are still checked against the real name. */
  async function reach(profile: Profile, password: string, forwardId: string) {
    const config = toConfig(profile, password)
    await forwarder.close(forwardId)
    if (!profile.tunnel) return config
    const { port } = await forwarder.open(profile.tunnel, forwardId, {
      kind: 'local', listenPort: 0, targetHost: profile.host, targetPort: profile.port,
    })
    return { ...config, host: '127.0.0.1', port, tlsServerName: profile.host }
  }

  const services = {
    async listProfiles() {
      return all()
    },
    async saveProfile(input) {
      const { password, id: given, ...fields } = ProfileInput.parse(input)
      const existing = given ? find(given) : undefined
      const profile: Profile = { ...fields, id: existing?.id ?? randomUUID() }
      if (password) vault.set(profile.id, password)
      else if (password === '' || (existing && !sameTarget(existing, profile))) vault.delete(profile.id)
      profiles.set([...profiles.get().filter((p) => p.id !== profile.id), profile])
      return profile
    },
    async deleteProfile(raw) {
      const id = Id.parse(raw)
      await host.call('disconnect', { connectionId: id })
      await forwarder.close(`db:${id}`)
      vault.delete(id)
      profiles.set(profiles.get().filter((p) => p.id !== id))
    },
    async testProfile(input) {
      const { password, id, ...fields } = ProfileInput.parse(input)
      let secret = password
      if (secret === undefined && id && sameTarget(find(id), fields)) secret = vault.get(id) ?? ''
      const forwardId = `db-test:${randomUUID()}`
      try {
        return await host.call('test', await reach({ ...fields, id: '' }, secret ?? '', forwardId))
      } finally {
        await forwarder.close(forwardId)
      }
    },
    async connect(raw) {
      const profile = find(Id.parse(raw))
      const forwardId = `db:${profile.id}`
      await host.call('disconnect', { connectionId: profile.id })
      const config = await reach(profile, vault.get(profile.id) ?? '', forwardId)
      try {
        return await host.call('connect', { connectionId: profile.id, config })
      } catch (error) {
        await forwarder.close(forwardId)
        throw error
      }
    },
    async disconnect(raw) {
      const id = Id.parse(raw)
      await host.call('disconnect', { connectionId: id })
      await forwarder.close(`db:${id}`)
    },
    async databases(raw) {
      return host.call('databases', { connectionId: Id.parse(raw) })
    },
    async tables(ref) {
      return host.call('tables', DatabaseRef.parse(ref))
    },
    async columns(ref) {
      return host.call('columns', TableRef.parse(ref))
    },
    async query(input) {
      const request = QueryInput.parse(input)
      const profile = find(request.connectionId)
      const reason = destructiveReason(request.sql, profile.engine)
      if (reason && !(await confirm(`Run this statement on "${profile.name}"?`, `${reason}\n\n${request.sql.slice(0, 800)}`))) {
        return null
      }
      const started = Date.now()
      const record = (error?: string) => {
        const entry: HistoryEntry = {
          at: new Date(started).toISOString(),
          connectionId: profile.id,
          // Statements that carry credentials are not persisted.
          sql: /\b(IDENTIFIED|PASSWORD)\b/i.test(request.sql)
            ? '[statement containing credentials]'
            : request.sql.slice(0, 10_000),
          durationMs: Date.now() - started,
          error: error && /\b(IDENTIFIED|PASSWORD)\b/i.test(request.sql) ? 'failed' : error,
        }
        history.set([entry, ...history.get()].slice(0, 200))
      }
      try {
        const result = await host.call<QueryResult>('query', request)
        record()
        return result
      } catch (error) {
        record((error as Error).message)
        throw error
      }
    },
    async cancel(ref) {
      await host.call('cancel', CancelRef.parse(ref))
    },
    async transaction(input) {
      await host.call('transaction', TxInput.parse(input))
    },
    async history() {
      return history.get()
    },
  } satisfies Partial<DevNexApi>
  /** For the AI features only; the interface does not need it. */
  const describe = (ref: unknown) => host.call<TableDetails[]>('describe', DatabaseRef.parse(ref))
  return { ...services, profile: find, describe }
}

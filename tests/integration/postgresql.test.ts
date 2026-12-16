// Runs against a real server when DEVNEX_PG_HOST is set (see docs/development/testing.md).
// Creates and drops the schema devnex_it and the role devnex_it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PostgresDriver } from '../../native/database-drivers/postgresql/driver.ts'
import type { PgConfig } from '../../native/database-drivers/postgresql/connection.ts'

const env = process.env
const config: PgConfig = {
  host: env.DEVNEX_PG_HOST ?? '',
  port: Number(env.DEVNEX_PG_PORT ?? 5432),
  user: env.DEVNEX_PG_USER ?? 'postgres',
  password: env.DEVNEX_PG_PASSWORD ?? '',
  tls: 'preferred',
}

describe.runIf(!!env.DEVNEX_PG_HOST)('PostgreSQL server', () => {
  const driver = new PostgresDriver()
  const run = async (sql: string, database?: string) => (await driver.executeQuery({ sql, database })).resultSets

  beforeAll(async () => {
    await driver.connect(config)
    await run('DROP SCHEMA IF EXISTS devnex_it CASCADE')
    await run('CREATE SCHEMA devnex_it')
    await run('CREATE TABLE devnex_it.t (id int8 PRIMARY KEY, name text, price numeric(10,2), raw bytea, ok bool)')
  })
  afterAll(async () => {
    await run('DROP SCHEMA IF EXISTS devnex_it CASCADE').catch(() => {})
    await driver.dispose()
  })

  it('round-trips unicode, binary, NULL and large integers', async () => {
    await run("INSERT INTO devnex_it.t VALUES (9223372036854775807, 'héllo 🚀', 12.30, '\\x00ff', true)")
    await run('INSERT INTO devnex_it.t (id) VALUES (1)')
    const [set] = await run('SELECT * FROM t ORDER BY id', 'devnex_it')
    expect(set!.rows).toEqual([
      ['1', null, null, null, null],
      ['9223372036854775807', 'héllo 🚀', '12.30', Buffer.from([0, 255]), 'true'],
    ])
  })

  it('reports affected rows and server errors, and stays usable', async () => {
    expect((await run('UPDATE devnex_it.t SET ok = false'))[0]!.affectedRows).toBe('2')
    await expect(run('SELEC 1')).rejects.toMatchObject({ code: '42601' })
    await expect(run('SELECT 1; SELECT 2')).rejects.toMatchObject({ code: '42601' })
    await expect(run('COPY devnex_it.t TO STDOUT')).rejects.toThrow(/not supported/)
    await expect(run('COPY devnex_it.t FROM STDIN')).rejects.toThrow(/not supported/)
    expect((await run('SELECT 1'))[0]!.rows).toEqual([[1]])
  })

  it('reads metadata', async () => {
    expect(await driver.getDatabases()).toContain('postgres')
    expect(await driver.listNamespaces()).toContain('devnex_it')
    expect(await driver.getTables('postgres', 'devnex_it')).toEqual([{ name: 't', type: 'table' }])
    expect((await driver.listColumns('devnex_it', 't'))[0]).toMatchObject({ name: 'id', type: 'bigint', key: 'PRI', nullable: false })
  })

  it('rolls back, and refuses to commit a failed transaction', async () => {
    await driver.beginTransaction()
    await run('INSERT INTO devnex_it.t (id) VALUES (2)')
    await driver.rollbackTransaction()
    expect((await run('SELECT count(*) FROM devnex_it.t WHERE id = 2'))[0]!.rows).toEqual([['0']])
    await driver.beginTransaction()
    await expect(run('SELECT 1/0')).rejects.toMatchObject({ code: '22012' })
    await expect(driver.commitTransaction()).rejects.toMatchObject({ code: '25P02' })
  })

  it('streams large results and values over 16 MiB', async () => {
    const [many] = await run('SELECT generate_series(1, 50000)')
    expect(many).toMatchObject({ truncated: true })
    const [big] = await run(`SELECT length('${'a'.repeat(17 * 1024 * 1024)}'), repeat('b', 17 * 1024 * 1024)`)
    expect(String(big!.rows[0]![1])).toHaveLength(17 * 1024 * 1024)
  })

  it('cancels a running query', async () => {
    const running = driver.executeQuery({ sql: 'SELECT pg_sleep(20)', executionId: 'slow' })
    await new Promise((r) => setTimeout(r, 500))
    const started = Date.now()
    // Listen before cancelling: the rejection can arrive while cancelQuery is still returning.
    const rejected = expect(running).rejects.toMatchObject({ code: '57014' })
    await driver.cancelQuery('slow')
    await rejected
    expect(Date.now() - started).toBeLessThan(10_000)
  })

  it.each(['scram-sha-256', 'md5'])('logs in with %s and rejects a wrong password', async (method) => {
    await run('DROP ROLE IF EXISTS devnex_it')
    await run(`SET password_encryption = '${method}'`)
    await run("CREATE ROLE devnex_it LOGIN PASSWORD 'Devnex-it-1'")
    try {
      const other = new PostgresDriver()
      await other.connect({ ...config, user: 'devnex_it', password: 'Devnex-it-1' })
      await other.dispose()
      await expect(other.connect({ ...config, user: 'devnex_it', password: 'wrong' })).rejects.toMatchObject({ code: '28P01' })
    } finally {
      await run('DROP ROLE devnex_it')
    }
  })

  it.runIf(env.DEVNEX_PG_TLS === '1')('connects and cancels over TLS', async () => {
    const secure = new PostgresDriver()
    await secure.connect({ ...config, tls: 'required' })
    expect((await secure.testConnection()).secure).toBe(true)
    const running = secure.executeQuery({ sql: 'SELECT pg_sleep(20)', executionId: 'tls' })
    await new Promise((r) => setTimeout(r, 500))
    const rejected = expect(running).rejects.toMatchObject({ code: '57014' })
    await secure.cancelQuery('tls')
    await rejected
    await secure.dispose()
    await expect(secure.connect({ ...config, tls: 'verify' })).rejects.toThrow(/certificate/i)
  })
})

// Runs against a real server when DEVNEX_MYSQL_HOST is set (see docs/development/testing.md).
// Creates and drops its own database, devnex_it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MySqlDriver } from '../../native/database-drivers/mysql/driver.ts'
import type { MySqlConfig } from '../../native/database-drivers/mysql/connection.ts'

const env = process.env
const config: MySqlConfig = {
  host: env.DEVNEX_MYSQL_HOST ?? '',
  port: Number(env.DEVNEX_MYSQL_PORT ?? 3306),
  user: env.DEVNEX_MYSQL_USER ?? 'root',
  password: env.DEVNEX_MYSQL_PASSWORD ?? '',
  tls: 'preferred',
}

describe.runIf(!!env.DEVNEX_MYSQL_HOST)('MySQL server', () => {
  const driver = new MySqlDriver()
  const run = async (sql: string) => (await driver.executeQuery({ sql })).resultSets

  beforeAll(async () => {
    await driver.connect(config)
    await run('DROP DATABASE IF EXISTS devnex_it')
    await run('CREATE DATABASE devnex_it')
    await run('CREATE TABLE devnex_it.t (id BIGINT PRIMARY KEY, name VARCHAR(50), price DECIMAL(10,2), raw BLOB)')
  })
  afterAll(async () => {
    await run('DROP DATABASE IF EXISTS devnex_it').catch(() => {})
    await driver.dispose()
  })

  it('round-trips unicode, binary, NULL and large integers', async () => {
    await run("INSERT INTO devnex_it.t VALUES (9223372036854775807, 'héllo 🚀', 12.30, X'00ff')")
    await run('INSERT INTO devnex_it.t VALUES (1, NULL, NULL, NULL)')
    const [set] = await run('SELECT * FROM devnex_it.t ORDER BY id')
    expect(set!.rows).toEqual([
      ['1', null, null, null],
      ['9223372036854775807', 'héllo 🚀', '12.30', Buffer.from([0, 255])],
    ])
  })

  it('reads metadata', async () => {
    expect(await driver.getDatabases()).toContain('devnex_it')
    expect(await driver.getTables('devnex_it')).toEqual([{ name: 't', type: 'table' }])
    expect((await driver.getColumns('devnex_it', 't'))[0]).toMatchObject({ name: 'id', key: 'PRI' })
  })

  it('rolls back a transaction', async () => {
    await driver.beginTransaction()
    await run('INSERT INTO devnex_it.t (id) VALUES (2)')
    await driver.rollbackTransaction()
    expect((await run('SELECT COUNT(*) FROM devnex_it.t WHERE id = 2'))[0]!.rows).toEqual([['0']])
  })

  it('sends statements and reads rows larger than 16 MiB', async () => {
    const [[, limit]] = (await run("SHOW VARIABLES LIKE 'max_allowed_packet'"))[0]!.rows as [[string, string]]
    if (Number(limit) < 20 * 1024 * 1024) return
    const [set] = await run(`SELECT LENGTH('${'a'.repeat(17 * 1024 * 1024)}'), REPEAT('b', 17 * 1024 * 1024)`)
    expect(String(set!.rows[0]![1])).toHaveLength(17 * 1024 * 1024)
  })

  it('cancels a running query', async () => {
    const started = Date.now()
    const running = driver.executeQuery({ sql: 'SELECT SLEEP(20)', executionId: 'slow' })
    await new Promise((r) => setTimeout(r, 500))
    const settled = running.catch(() => {})
    await driver.cancelQuery('slow')
    await settled
    expect(Date.now() - started).toBeLessThan(10_000)
  })

  it('logs in with a password, with and without TLS', async () => {
    await run("DROP USER IF EXISTS 'devnex_it'@'%'")
    await run("CREATE USER 'devnex_it'@'%' IDENTIFIED BY 'Devnex-it-1'")
    try {
      const login = { ...config, user: 'devnex_it', password: 'Devnex-it-1' }
      // First login uses the full caching_sha2_password exchange.
      for (const extra of [{ tls: 'disabled' as const, allowPublicKeyRetrieval: true }, { tls: 'required' as const }]) {
        await run('FLUSH PRIVILEGES')
        const other = new MySqlDriver()
        await other.connect({ ...login, ...extra })
        expect((await other.testConnection()).secure).toBe(extra.tls === 'required')
        await other.dispose()
      }
    } finally {
      await run("DROP USER 'devnex_it'@'%'")
    }
  })
})

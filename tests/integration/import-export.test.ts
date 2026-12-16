// Real servers. Uses the same variables as the driver suites.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MySqlConnection } from '../../native/database-drivers/mysql/connection.ts'
import { PgConnection } from '../../native/database-drivers/postgresql/connection.ts'
import type { Job } from '../../packages/contracts/data.ts'
import type { ColumnInfo } from '../../packages/contracts/driver.ts'
import { exportRows, importRows, runScript, type JobContext, type Session } from '../../packages/import-export/jobs.ts'
import type { Engine } from '../../packages/import-export/writers.ts'

const env = process.env

const engines = [
  {
    engine: 'mysql' as Engine,
    skip: !env.DEVNEX_MYSQL_HOST,
    connect: () => MySqlConnection.connect({
      host: env.DEVNEX_MYSQL_HOST!, port: Number(env.DEVNEX_MYSQL_PORT ?? 3306), user: env.DEVNEX_MYSQL_USER ?? 'root',
      password: env.DEVNEX_MYSQL_PASSWORD ?? '', database: '', tls: 'preferred', allowPublicKeyRetrieval: true,
    }),
    setup: ['DROP DATABASE IF EXISTS devnex_io', 'CREATE DATABASE devnex_io'],
    namespace: 'devnex_io',
    binary: 'VARBINARY(32)',
    bytes: 'X\'00ff5c27\'',
    series: (n: number) => `INSERT INTO devnex_io.big (id, s) WITH RECURSIVE g(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM g WHERE i < ${n}) SELECT /*+ SET_VAR(cte_max_recursion_depth=1000000) */ i, CONCAT('row ', i) FROM g`,
  },
  {
    engine: 'postgresql' as Engine,
    skip: !env.DEVNEX_PG_HOST,
    connect: () => PgConnection.connect({
      host: env.DEVNEX_PG_HOST!, port: Number(env.DEVNEX_PG_PORT ?? 5432), user: env.DEVNEX_PG_USER ?? 'postgres',
      password: env.DEVNEX_PG_PASSWORD ?? '', database: 'postgres', tls: 'preferred',
    }),
    setup: ['DROP SCHEMA IF EXISTS devnex_io CASCADE', 'CREATE SCHEMA devnex_io'],
    namespace: 'devnex_io',
    binary: 'bytea',
    bytes: "'\\x00ff5c27'::bytea",
    series: (n: number) => `INSERT INTO devnex_io.big (id, s) SELECT i, 'row ' || i FROM generate_series(1, ${n}) i`,
  },
]

for (const target of engines) {
  describe.skipIf(target.skip)(`import and export on ${target.engine}`, () => {
    let session: Session & { close(): Promise<void>; useDatabase?(name: string): Promise<void> }
    let dir: string
    const { engine, namespace: ns } = target

    const rows = async (sql: string) => {
      const out: unknown[][] = []
      for await (const e of session.stream(sql)) if (e.type === 'row') out.push(e.row)
      return out
    }
    const context = (): JobContext => ({
      engine, session, signal: new AbortController().signal, report: () => {},
      job: { id: '', kind: 'import', file: '', state: 'running', count: 0, skipped: 0, done: 0, total: 0, problems: [] } as Job,
    })
    const column = (name: string, type: string): ColumnInfo => ({ name, type, nullable: true, key: '' })
    const columns = [column('id', 'int'), column('s', 'text'), column('n', 'decimal'), column('b', target.binary)]
    const table = (name: string) => ({ namespace: ns, table: name, columns })
    const create = (name: string) => rows(`CREATE TABLE ${ns}.${name} (id INT PRIMARY KEY, s TEXT, n DECIMAL(30,10), b ${target.binary})`)
    const dump = (name: string) => rows(`SELECT id, s, n, b FROM ${ns}.${name} ORDER BY id`)

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), 'devnex-io-'))
      session = await target.connect()
      for (const sql of target.setup) await rows(sql)
      await create('src')
      const text = engine === 'mysql' ? "CONVERT(X'6927732061205c2022632c0a0d0a78c3a9' USING utf8mb4)" : `E'i\\'s a \\\\ "c,\\n\\r\\nx\\u00e9'`
      await rows(`INSERT INTO ${ns}.src VALUES (1, ${text}, 12345678901234567.0000000001, ${target.bytes}), (2, '', -1, NULL), (3, NULL, NULL, NULL)`)
    }, 60_000)

    afterAll(async () => {
      await session?.close()
      if (dir) rmSync(dir, { recursive: true, force: true })
    })

    for (const format of ['csv', 'json', 'sql']) {
      it(`round-trips every value through ${format}`, async () => {
        const file = join(dir, `src.${format}`)
        await exportRows(context(), { namespace: ns, table: 'src' }, file)
        const name = `copy_${format}`
        await create(name)
        if (format === 'sql') {
          if (engine === 'mysql') await session.useDatabase!(ns)
          else await rows(`SET search_path TO ${ns}`)
          writeFileSync(file, readFileSync(file, 'utf8').replace(/INSERT INTO ([`"])src[`"]/g, `INSERT INTO $1${name}$1`))
          await runScript(context(), file, 'stop')
        } else {
          const ctx = context()
          await importRows(ctx, table(name), file, 'rollback')
          expect(ctx.job.count).toBe(3)
        }
        expect(await dump(name)).toEqual(await dump('src'))
      })
    }

    it('undoes everything, or keeps the good rows, when some fail', async () => {
      await create('bad')
      const file = join(dir, 'bad.csv')
      writeFileSync(file, 'id,s\n1,a\n2,b\n1,duplicate\n3,c\n')
      await expect(importRows(context(), table('bad'), file, 'rollback')).rejects.toThrow('Rows 1–4')
      expect(await dump('bad')).toHaveLength(0)
      const ctx = context()
      await importRows(ctx, table('bad'), file, 'skip')
      expect(ctx.job).toMatchObject({ count: 3, skipped: 1 })
      expect(ctx.job.problems[0]).toContain('Row 3')
    })

    it('rejects columns the table does not have', async () => {
      const file = join(dir, 'unknown.json')
      writeFileSync(file, '[{"id":9,"nope":1}]')
      await expect(importRows(context(), table('src'), file, 'rollback')).rejects.toThrow('no column "nope"')
      // The session is still usable after the failure.
      expect(await rows('SELECT 1')).toHaveLength(1)
    })

    it('moves 200,000 rows in batches', async () => {
      await rows(`CREATE TABLE ${ns}.big (id INT PRIMARY KEY, s TEXT)`)
      await rows(`CREATE TABLE ${ns}.big_copy (id INT PRIMARY KEY, s TEXT)`)
      await rows(target.series(200_000))
      const file = join(dir, 'big.csv')
      const out = context()
      await exportRows(out, { namespace: ns, table: 'big' }, file)
      expect(out.job.count).toBe(200_000)
      const back = context()
      await importRows(back, { namespace: ns, table: 'big_copy', columns: [column('id', 'int'), column('s', 'text')] }, file, 'rollback')
      expect(back.job).toMatchObject({ count: 200_000, done: back.job.total })
      expect((await rows(`SELECT COUNT(*), SUM(id) FROM ${ns}.big_copy`))[0]!.map(String)).toEqual(['200000', '20000100000'])
    }, 120_000)

    /** Cancels the way the database host does: abort, and interrupt the running statement. */
    const cancelling = (afterMs: number) => {
      const controller = new AbortController()
      controller.signal.addEventListener('abort', () => void session.cancel())
      setTimeout(() => controller.abort(), afterMs)
      return { ...context(), signal: controller.signal }
    }
    const sleep = engine === 'mysql' ? 'SELECT SLEEP(30)' : 'SELECT pg_sleep(30)'

    it('cancels a running statement, even the last one in a file', async () => {
      const file = join(dir, 'slow.sql')
      writeFileSync(file, `${sleep};`)
      for (const onError of ['stop', 'skip'] as const) {
        const started = Date.now()
        await expect(runScript(cancelling(300), file, onError)).rejects.toThrow()
        expect(Date.now() - started).toBeLessThan(10_000)
        expect(await rows('SELECT 1')).toHaveLength(1)
      }
    }, 30_000)

    it('cancels an export and leaves no file', async () => {
      const file = join(dir, 'cancelled.csv')
      await expect(exportRows(cancelling(300), { sql: sleep }, file)).rejects.toThrow()
      expect(() => readFileSync(file)).toThrow()
      expect(() => readFileSync(`${file}.devnex-part`)).toThrow()
    }, 30_000)

    it('leaves no file behind when an export fails, and never writes', async () => {
      const file = join(dir, 'none.csv')
      await expect(exportRows(context(), { sql: `DELETE FROM ${ns}.src` }, file)).rejects.toThrow('reads data')
      await expect(exportRows(context(), { sql: 'SELECT * FROM missing_table' }, file)).rejects.toThrow()
      expect(() => readFileSync(file)).toThrow()
      expect(() => readFileSync(`${file}.devnex-part`)).toThrow()
    })
  })
}

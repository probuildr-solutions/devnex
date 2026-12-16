// Real servers: indexes, constraints and estimates as the catalogue reports them.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MySqlDriver } from '../../native/database-drivers/mysql/driver.ts'
import { PostgresDriver } from '../../native/database-drivers/postgresql/driver.ts'

const env = process.env
const engines = [
  {
    name: 'mysql', skip: !env.DEVNEX_MYSQL_HOST, create: () => new MySqlDriver(),
    config: {
      host: env.DEVNEX_MYSQL_HOST!, port: Number(env.DEVNEX_MYSQL_PORT ?? 3306), user: env.DEVNEX_MYSQL_USER ?? 'root',
      password: env.DEVNEX_MYSQL_PASSWORD ?? '', database: '', tls: 'preferred' as const, allowPublicKeyRetrieval: true,
    },
    drop: 'DROP DATABASE IF EXISTS devnex_describe', make: 'CREATE DATABASE devnex_describe',
    primary: /primary key PRIMARY using BTREE \(id\)/, index: /unique index by_name using BTREE \(name, id\)/,
    foreign: /foreign key child_parent \(parent_id\) references parent \(id\)/,
  },
  {
    name: 'postgresql', skip: !env.DEVNEX_PG_HOST, create: () => new PostgresDriver(),
    config: {
      host: env.DEVNEX_PG_HOST!, port: Number(env.DEVNEX_PG_PORT ?? 5432), user: env.DEVNEX_PG_USER ?? 'postgres',
      password: env.DEVNEX_PG_PASSWORD ?? '', database: 'postgres', tls: 'preferred' as const,
    },
    drop: 'DROP SCHEMA IF EXISTS devnex_describe CASCADE', make: 'CREATE SCHEMA devnex_describe',
    primary: /parent_pkey/, index: /UNIQUE INDEX by_name .*\(name, id\)/,
    foreign: /child_parent: FOREIGN KEY \(parent_id\) REFERENCES devnex_describe\.parent\(id\)/,
  },
]

for (const target of engines) {
  describe.skipIf(target.skip)(`describing tables on ${target.name}`, () => {
    const driver = target.create() as InstanceType<typeof MySqlDriver>
    const run = (sql: string) => driver.executeQuery({ sql })

    beforeAll(async () => {
      await driver.connect(target.config as never)
      await run(target.drop)
      await run(target.make)
      await run('CREATE TABLE devnex_describe.parent (id INT PRIMARY KEY, name VARCHAR(40))')
      await run('CREATE UNIQUE INDEX by_name ON devnex_describe.parent (name, id)')
      await run('CREATE TABLE devnex_describe.child (parent_id INT, CONSTRAINT child_parent FOREIGN KEY (parent_id) REFERENCES devnex_describe.parent (id))')
    }, 60_000)
    afterAll(async () => {
      await run(target.drop)
      await driver.disconnect()
    })

    it('lists indexes, foreign keys and size estimates', async () => {
      const tables = await driver.describeTables('devnex_describe')
      const parent = tables.find((t) => t.table === 'parent')!
      const child = tables.find((t) => t.table === 'child')!
      expect(parent.indexes.join('\n')).toMatch(target.primary)
      expect(parent.indexes.join('\n')).toMatch(target.index)
      expect(child.constraints.join('\n')).toMatch(target.foreign)
      expect(parent.bytes).toBeGreaterThanOrEqual(0)
      expect(await driver.describeTables('no_such_schema')).toEqual([])
    })
  })
}

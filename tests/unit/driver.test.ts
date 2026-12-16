import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { MySqlDriver, literal, quoteIdentifier } from '../../native/database-drivers/mysql/driver.ts'
import { column, eofRows, error, fakeServer, ok, textRow } from './fake-mysql.ts'

const statements: string[] = []
let server: Awaited<ReturnType<typeof fakeServer>>
let driver: MySqlDriver

beforeAll(async () => {
  server = await fakeServer('s3cret', (sql) => {
    statements.push(sql)
    if (sql === 'many') {
      const rows = Array.from({ length: 5000 }, (_, i) => textRow(String(i), null))
      return [Buffer.from([2]), column('n', 3), column('s'), ...rows, eofRows()]
    }
    if (sql === 'multi') return [Buffer.from([1]), column('a'), textRow('x'), eofRows(true), ok(false, 3)]
    if (sql === 'bad') return [error(1064, 'syntax error')]
    if (sql === 'infile') return [Buffer.concat([Buffer.from([0xfb]), Buffer.from('/etc/passwd')])]
    if (sql === 'garbage') return [Buffer.from([1]), column('a'), Buffer.from([9, 1])]
    return [ok()]
  })
})
afterAll(() => server.close())
afterEach(() => driver.dispose())

const connect = async (password = 's3cret') => {
  driver = new MySqlDriver()
  await driver.connect({ host: '127.0.0.1', port: server.port, user: 'dev', password, tls: 'preferred' })
  return driver
}

describe('MySqlDriver', () => {
  it('authenticates and reports the server', async () => {
    await connect()
    expect(await driver.testConnection()).toMatchObject({ serverVersion: '8.4.0-fake', secure: false })
  })

  it('surfaces bad credentials', async () => {
    await expect(connect('wrong')).rejects.toMatchObject({ errno: 1045, sqlState: '42000' })
  })

  it('refuses to continue without TLS when TLS is required', async () => {
    driver = new MySqlDriver()
    await expect(
      driver.connect({ host: '127.0.0.1', port: server.port, user: 'dev', password: 's3cret', tls: 'required' }),
    ).rejects.toMatchObject({ code: 'TLS_UNAVAILABLE' })
  })

  it('streams large results and keeps only maxRows', async () => {
    await connect()
    const { resultSets } = await driver.executeQuery({ sql: 'many', maxRows: 100 })
    expect(resultSets[0]).toMatchObject({ truncated: true })
    expect(resultSets[0]!.rows).toHaveLength(100)
    expect(resultSets[0]!.rows[99]).toEqual([99, null])
    await driver.testConnection()
  })

  it('returns every result set', async () => {
    await connect()
    const { resultSets } = await driver.executeQuery({ sql: 'multi' })
    expect(resultSets.map((r) => [r.rows, r.affectedRows])).toEqual([[[['x']], '0'], [[], '3']])
  })

  it('stays usable after a server error', async () => {
    await connect()
    await expect(driver.executeQuery({ sql: 'bad' })).rejects.toMatchObject({ errno: 1064 })
    await expect(driver.executeQuery({ sql: 'ok' })).resolves.toBeDefined()
  })

  it('refuses LOCAL INFILE requests and drops the session', async () => {
    await connect()
    await expect(driver.executeQuery({ sql: 'infile' })).rejects.toThrow(/local file/)
    await expect(driver.executeQuery({ sql: 'ok' })).rejects.toMatchObject({ code: 'CONNECTION_LOST' })
  })

  it('reports a malformed row as an error', async () => {
    await connect()
    await expect(driver.executeQuery({ sql: 'garbage' })).rejects.toThrow(/Malformed/)
  })

  it('sends transaction statements', async () => {
    await connect()
    statements.length = 0
    await driver.beginTransaction()
    await driver.commitTransaction()
    await driver.rollbackTransaction()
    expect(statements).toEqual(['START TRANSACTION', 'COMMIT', 'ROLLBACK'])
  })

  it('quotes names and literals safely', () => {
    expect(quoteIdentifier('a`b')).toBe('`a``b`')
    expect(literal("x' OR 1=1 --")).toMatch(/^CONVERT\(X'[0-9a-f]+' USING utf8mb4\)$/)
  })
})

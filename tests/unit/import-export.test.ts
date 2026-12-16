import { describe, expect, it } from 'vitest'
import { csvReader, detectDelimiter, jsonReader, sqlReader } from '../../packages/import-export/readers.ts'
import { csvWriter, jsonWriter, sqlLiteral, sqlWriter } from '../../packages/import-export/writers.ts'
import { isReadStatement } from '../../packages/import-export/jobs.ts'

/** Feeds the text in pieces of every size, which must not change the result. */
function every<T>(text: string, make: () => { push(c: string): T[]; finish(): T[] }): T[] {
  const run = (size: number) => {
    const reader = make()
    const out: T[] = []
    for (let i = 0; i < text.length; i += size) out.push(...reader.push(text.slice(i, i + size)))
    return [...out, ...reader.finish()]
  }
  const whole = run(text.length || 1)
  for (let size = 1; size <= 13; size++) expect(run(size), `chunks of ${size}`).toEqual(whole)
  return whole
}

describe('CSV', () => {
  it('reads quotes, embedded breaks, empty and missing values', () => {
    const rows = every('﻿a,b,c\r\n1,"x, ""y""\nz",\r\n2,"",plain\n\n3,4,5', () => csvReader(','))
    expect(rows).toEqual([['a', 'b', 'c'], ['1', 'x, "y"\nz', null], ['2', '', 'plain'], ['3', '4', '5']])
  })

  it('rejects an unclosed quote', () => {
    const reader = csvReader(',')
    reader.push('a,"b')
    expect(() => reader.finish()).toThrow('inside a quoted field')
  })

  it('finds the delimiter from the header', () => {
    expect(detectDelimiter('a;b;c\n1;2;3')).toBe(';')
    expect(detectDelimiter('a\tb\nx,y,z')).toBe('\t')
    expect(detectDelimiter('"a;b;c",d\n')).toBe(',')
  })

  it('writes what it reads back', () => {
    const writer = csvWriter()
    const text = writer.start(['n', 's']) + writer.row([1, 'a,"b"\n']) + writer.row([null, '']) + writer.row([Buffer.from([0, 255]), ' x '])
    expect(every(text, () => csvReader(','))).toEqual([['n', 's'], ['1', 'a,"b"\n'], [null, ''], ['0x00ff', ' x ']])
  })
})

describe('JSON', () => {
  it('reads an array or one object per line, keeping large numbers exact', () => {
    const expected = [{ id: '12345678901234567890', s: '}{"[', n: -1.5e3, o: { a: [1, null] } }, { id: 2 }]
    const objects = '{"id":12345678901234567890,"s":"}{\\"[","n":-1.5e3,"o":{"a":[1,null]}}'
    expect(every(`[${objects},\n {"id":2}]`, jsonReader)).toEqual(expected)
    expect(every(`${objects}\n{"id":2}\n`, jsonReader)).toEqual(expected)
  })

  it('rejects anything but objects, and truncated input', () => {
    expect(() => jsonReader().push('[1,2]')).toThrow('array of objects')
    const reader = jsonReader()
    reader.push('[{"a":1')
    expect(() => reader.finish()).toThrow('inside an object')
  })

  it('writes valid JSON with unique keys', () => {
    const writer = jsonWriter()
    const text = writer.start(['a', 'a']) + writer.row([1, null]) + writer.row(['x', Buffer.from([1])]) + writer.end()
    expect(JSON.parse(text)).toEqual([{ a: 1, a_2: null }, { a: 'x', a_2: '0x01' }])
  })
})

describe('SQL scripts', () => {
  const mysql = () => sqlReader('mysql')
  const postgres = () => sqlReader('postgresql')

  it('splits on semicolons outside strings, names and comments', () => {
    const script = `-- a; comment\nSELECT 'a;b', "c;d", \`e;f\`, 'it\\'s;';\n# more;\n/* block; */\nINSERT INTO t VALUES (1);\n;  \nSELECT 2 -- tail;`
    expect(every(script, mysql)).toEqual([
      `-- a; comment\nSELECT 'a;b', "c;d", \`e;f\`, 'it\\'s;'`,
      '# more;\n/* block; */\nINSERT INTO t VALUES (1)',
      'SELECT 2 -- tail;',
    ])
  })

  it('keeps MySQL executable comments and follows DELIMITER', () => {
    const script = '/*!40101 SET NAMES utf8 */;\nDELIMITER $$\nCREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END$$\nDELIMITER ;\nSELECT 3;'
    expect(every(script, mysql)).toEqual([
      '/*!40101 SET NAMES utf8 */',
      'CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END',
      'SELECT 3',
    ])
  })

  it('understands PostgreSQL dollar quoting, escape strings and dump lines', () => {
    const script = `\\restrict abc\nCREATE FUNCTION f() RETURNS int AS $body$ SELECT ';'; $body$ LANGUAGE sql;\nSELECT 'c:\\', E'a\\';b', $$;$$, a$1 FROM t;\n\\unrestrict abc\n`
    expect(every(script, postgres)).toEqual([
      "CREATE FUNCTION f() RETURNS int AS $body$ SELECT ';'; $body$ LANGUAGE sql",
      "SELECT 'c:\\', E'a\\';b', $$;$$, a$1 FROM t",
    ])
  })

  it('refuses what it cannot run', () => {
    expect(() => every('COPY public.t (a) FROM stdin;\n1\n\\.\n', postgres)).toThrow('pg_dump --inserts')
    expect(() => every('\\connect other\n', postgres)).toThrow('psql commands')
    expect(() => every("SELECT 'open", mysql)).toThrow('ends inside')
  })

  it('writes batched inserts with safe literals', () => {
    expect(sqlLiteral('mysql', "it's")).toBe("'it''s'")
    expect(sqlLiteral('mysql', 'a\\b')).toBe("CONVERT(X'615c62' USING utf8mb4)")
    expect(sqlLiteral('postgresql', "a\\'")).toBe("E'a\\\\'''")
    const writer = sqlWriter('postgresql', 'we"ird')
    writer.start(['a'])
    let text = ''
    for (let i = 0; i < 501; i++) text += writer.row([i])
    text += writer.end()
    expect(every(text, postgres)).toHaveLength(2)
    expect(text).toContain('INSERT INTO "we""ird" ("a") VALUES')
  })

  it('exports only statements that read', () => {
    for (const sql of ['select 1', '-- x\n WITH a AS (select 1) select * from a;', '(SELECT 1) UNION (SELECT 2)']) {
      expect(isReadStatement(sql), sql).toBe(true)
    }
    for (const sql of ['delete from t', 'drop table t', '/* select */ update t set a=1', '']) expect(isReadStatement(sql), sql).toBe(false)
  })
})

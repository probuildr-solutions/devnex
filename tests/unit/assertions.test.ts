import { describe, expect, it } from 'vitest'
import type { HttpResponseData, RequestSpec } from '../../packages/contracts/http.ts'
import { evaluate, format, parse } from '../../packages/core/assertions.ts'
import { toCurl } from '../../packages/core/curl.ts'

const response = (over: Partial<HttpResponseData> = {}): HttpResponseData => ({
  status: 200, statusText: 'OK', httpVersion: '1.1',
  headers: [['Content-Type', 'application/json; charset=utf-8'], ['X-Id', '7']],
  body: JSON.stringify({ items: [{ id: 3, name: 'Ada' }], total: 1, ok: true, none: null, 'a b': 'x' }),
  bodyBytes: 80, truncated: false, durationMs: 120.4, firstByteMs: 20, finalUrl: 'http://x/', redirects: 0, secure: false,
  ...over,
})
const run = (text: string, over?: Partial<HttpResponseData>) => {
  const { assertions, errors } = parse(text)
  expect(errors).toEqual([])
  return evaluate(assertions, response(over)).map((o) => o.ok)
}

describe('checks', () => {
  it('passes and fails on status, time, headers and body text', () => {
    expect(run('status 200\nstatus == 200\nstatus != 404\nstatus < 300\ntime < 500\ntime > 100')).toEqual([true, true, true, true, true, true])
    expect(run('status == 201\ntime < 50\nstatus > 200')).toEqual([false, false, false])
    expect(run('header content-type contains json\nheader x-id == 7\nheader x-id exists\nheader x-nope missing\nheader x-id matches ^\\d+$')).toEqual([true, true, true, true, true])
    expect(run('header x-nope exists\nheader x-id != 7')).toEqual([false, false])
    expect(run('body contains Ada\nbody matches "total":\\s*1\nbody != x')).toEqual([true, true, true])
  })

  it('reads values from JSON by path', () => {
    expect(run('json $.items[0].id == 3\njson items[0].name == Ada\njson $.total > 0\njson $.ok == true\njson $.none == null\njson $.items exists\njson $["a b"] == x\njson $.nope missing')).toEqual(
      Array(8).fill(true),
    )
    expect(run('json $.items[1] exists\njson $.items[0].id == 4\njson $.total.x exists')).toEqual([false, false, false])
  })

  it('says what was found when a check fails', () => {
    const [a, b, c] = evaluate(parse('status == 404\njson $.nope exists\nheader x-id == 9').assertions, response())
    expect(a).toMatchObject({ ok: false, detail: 'got 200' })
    expect(b).toMatchObject({ ok: false, detail: 'not found' })
    expect(c).toMatchObject({ ok: false, detail: 'got 7' })
    const html = evaluate(parse('json $.a exists').assertions, response({ body: '<html>' }))
    expect(html[0]).toMatchObject({ ok: false, detail: 'the body is not JSON' })
    expect(evaluate(parse('json $.a exists').assertions, response({ body: null }))[0]!.detail).toBe('the body is not text')
  })

  it('reports lines that make no sense, and keeps the rest', () => {
    const { assertions, errors } = parse('# off\n\nstatus == 200\nstatus contains 2\nheader == 1\njson $.a <\ntime < fast\nbody matches (\nfoo bar\njson exists')
    expect(assertions).toHaveLength(1)
    expect(errors.map((e) => e.split(': ')[1])).toEqual([
      'status cannot use contains', 'needs a header name', 'needs a value', 'needs a number', 'is not a valid pattern',
      'starts with status, time, header, json or body', 'needs a path such as $.id',
    ])
  })

  it('writes checks back out the way they were typed', () => {
    const text = 'status == 200\nheader content-type contains json\njson $.items[0].id exists\nbody matches a b\ntime < 500'
    expect(parse(text).assertions.map(format).join('\n')).toBe(text)
  })
})

describe('copy as curl', () => {
  const spec = (over: Partial<RequestSpec>): RequestSpec => ({
    method: 'GET', url: 'api.test/x', headers: [], body: '', bodyType: 'none', auth: { type: 'none' },
    followRedirects: true, verifyTls: true, assertions: [], ...over,
  })
  it('quotes everything and keeps variables unfilled', () => {
    expect(toCurl(spec({
      method: 'POST', url: '{{base}}/it\'s', verifyTls: false, followRedirects: false,
      headers: [['Accept', 'a/b']], bodyType: 'json', body: '{"n":"O\'Neil"}', auth: { type: 'bearer', token: '{{token}}' },
    }))).toBe(`curl -X POST -k -H 'Accept: a/b' -H 'Authorization: Bearer {{token}}' -H 'Content-Type: application/json' --data-raw '{"n":"O'\\''Neil"}' 'http://{{base}}/it'\\''s'`)
  })
  it('handles basic auth, HEAD and an explicit content type', () => {
    expect(toCurl(spec({ method: 'HEAD', auth: { type: 'basic', username: 'me', password: '{{pw}}' } }))).toBe(`curl -I -L -u 'me:{{pw}}' 'http://api.test/x'`)
    expect(toCurl(spec({ method: 'PUT', headers: [['content-type', 'x/y']], bodyType: 'text', body: 'hi' }))).toBe(`curl -X PUT -L -H 'content-type: x/y' --data-raw 'hi' 'http://api.test/x'`)
  })
})

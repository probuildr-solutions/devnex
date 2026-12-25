import { describe, expect, it } from 'vitest'
import { fromFile } from '../../packages/core/openapi.ts'

const entry = (method: string, url: string, more: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ request: { method, url, headers: [], ...more }, response: { content: { mimeType: 'application/json' } }, ...extra })
const har = (...entries: unknown[]) => JSON.stringify({ log: { entries } })

describe('HAR import', () => {
  it('keeps the calls in order, once each, without page assets or cookies', () => {
    const read = fromFile(har(
      entry('GET', 'https://api.test/users?page=1', { headers: [{ name: ':method', value: 'GET' }, { name: 'Cookie', value: 'sid=1' }, { name: 'Host', value: 'api.test' }, { name: 'X-App', value: 'web' }] }),
      entry('GET', 'https://api.test/logo.png', {}, { _resourceType: 'image' }),
      entry('OPTIONS', 'https://api.test/users'),
      entry('POST', 'https://api.test/users', { postData: { mimeType: 'application/json', text: '{"a":1}' } }),
      entry('POST', 'https://api.test/users', { postData: { mimeType: 'application/json', text: '{"a":1}' } }),
      entry('POST', 'https://api.test/login', { postData: { mimeType: 'application/x-www-form-urlencoded', params: [{ name: 'user', value: 'a b' }] } }),
    ))
    expect(read.collection).toBe('HAR api.test')
    expect(read.requests.map((r) => r.name)).toEqual(['01 GET /users', '02 POST /users', '03 POST /login'])
    expect(read.requests[0]!.request.headers).toEqual([['X-App', 'web']])
    expect(read.requests[1]!.request).toMatchObject({ bodyType: 'json', body: '{"a":1}' })
    expect(read.requests[2]!.request).toMatchObject({ bodyType: 'form', body: 'user=a%20b' })
    expect(read.notes.join()).toMatch(/cookies were left out.*1 page asset/s)
  })
  it('says so when there is nothing to import', () => {
    expect(() => fromFile(har())).toThrow('no calls')
  })
})

import { describe, expect, it } from 'vitest'
import { fromCollection, toCollection } from '../../packages/core/collection.ts'
import { RequestSpec, type SavedRequest } from '../../packages/contracts/http.ts'

const saved = (name: string, request: object): SavedRequest => ({ id: crypto.randomUUID(), collection: 'Shop', name, request: RequestSpec.parse(request) })
const file = (body: object) => JSON.stringify({ info: { name: 'Shop', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, ...body })

describe('collections', () => {
  it('returns the same requests after export and import', () => {
    const requests = [
      saved('List', { method: 'GET', url: '{{base}}/items?q=a b', headers: [['Accept', 'application/json']], auth: { type: 'bearer', token: '{{token}}' }, assertions: [{ type: 'status', target: '', op: '==', value: '200' }] }),
      saved('Create', { method: 'POST', url: 'http://x.test/items', body: '{"a":1}', bodyType: 'json', auth: { type: 'apikey', name: 'X-Key', value: '{{key}}', in: 'query' }, verifyTls: false }),
      saved('Sign in', { method: 'POST', url: 'http://x.test/login', body: 'user=a%40b&scope=read%20write', bodyType: 'form', auth: { type: 'basic', username: 'u', password: '{{p}}' }, followRedirects: false }),
      saved('Machine', { method: 'GET', url: 'http://x.test', auth: { type: 'oauth2', grant: 'client_credentials', tokenUrl: '{{base}}/token', clientId: 'app', clientSecret: '{{s}}', scope: 'read', clientAuth: 'body' } }),
    ]
    const back = fromCollection(toCollection('Shop', requests))
    expect(back.notes).toEqual([])
    expect(back.requests).toEqual(requests.map(({ id: _, ...rest }) => rest))
  })

  it('reads folders, inherited auth and variables, and says what it left out', () => {
    const read = fromCollection(file({
      auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{t}}' }] },
      variable: [{ key: 'base', value: 'http://x.test' }],
      item: [
        { name: 'Admin', item: [{ name: 'Users', event: [{ listen: 'test' }], request: { method: 'get', url: { raw: '{{base}}/users' }, header: [{ key: 'A', value: '1' }, { key: 'B', value: '2', disabled: true }] } }] },
        { name: 'Upload', request: { method: 'POST', url: 'http://x.test', auth: { type: 'noauth' }, body: { mode: 'formdata', formdata: [] } } },
        { name: 'Odd', request: { method: 'PROPFIND', url: 'http://x.test' } },
      ],
    }))
    expect(read.requests.map((r) => [r.collection, r.name])).toEqual([['Shop / Admin', 'Users'], ['Shop', 'Upload']])
    expect(read.requests[0]!.request).toMatchObject({ method: 'GET', headers: [['A', '1']], auth: { type: 'bearer', token: '{{t}}' } })
    expect(read.requests[1]!.request).toMatchObject({ auth: { type: 'none' }, bodyType: 'none' })
    expect(read.notes).toEqual([
      'scripts were left out',
      'formdata bodies are not supported',
      '“Odd” was skipped: its method is not supported',
      'add these variables to an environment: base',
    ])
  })

  it('refuses other files', () => {
    expect(() => fromCollection('nope')).toThrow('not JSON')
    expect(() => fromCollection('{"openapi":"3.0.0"}')).toThrow('not a Postman collection')
  })
})

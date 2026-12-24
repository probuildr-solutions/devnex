import { describe, expect, it } from 'vitest'
import { fromFile } from '../../packages/core/openapi.ts'

const read = (spec: object) => fromFile(JSON.stringify(spec))

describe('OpenAPI import', () => {
  it('builds requests from an OpenAPI 3 description', () => {
    const done = read({
      openapi: '3.0.3',
      info: { title: 'Pets' },
      servers: [{ url: 'https://{region}.pets.test/v1/', variables: { region: { default: 'eu' } } }],
      security: [{ key: [] }],
      components: {
        securitySchemes: {
          key: { type: 'apiKey', in: 'header', name: 'X-Key' },
          auth: { type: 'oauth2', flows: { clientCredentials: { tokenUrl: 'https://id.test/token', scopes: {} } } },
        },
        schemas: { Pet: { type: 'object', properties: { name: { type: 'string', example: 'Rex' }, friend: { $ref: '#/components/schemas/Pet' } } } },
      },
      paths: {
        '/pets/{petId}': {
          parameters: [{ name: 'petId', in: 'path', required: true }],
          get: { summary: 'Read a pet', tags: ['pets'], parameters: [{ name: 'full', in: 'query', required: true }, { name: 'page', in: 'query' }, { name: 'X-Trace', in: 'header', required: true }] },
          put: { security: [{ auth: ['write'] }], requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' } } } } },
          delete: { security: [] },
        },
      },
    })
    const [get, put, remove] = done.requests
    expect(get).toMatchObject({ collection: 'Pets / pets', name: 'Read a pet' })
    expect(get!.request).toMatchObject({
      url: 'https://eu.pets.test/v1/pets/{{petId}}?full={{full}}',
      headers: [['X-Trace', '{{X-Trace}}']],
      auth: { type: 'apikey', name: 'X-Key', value: '{{apiKey}}' },
    })
    expect(put!.request).toMatchObject({ bodyType: 'json', auth: { type: 'oauth2', tokenUrl: 'https://id.test/token', scope: 'write', clientSecret: '{{clientSecret}}' } })
    // The schema refers to itself; the example still ends.
    expect(JSON.parse(put!.request.body!).friend.name).toBe('Rex')
    expect(remove!.request.auth).toEqual({ type: 'none' })
    expect(done.notes).toEqual(['optional parameters were left out', 'requests go to eu.pets.test, id.test: check that before sending'])
  })

  it('reads Swagger 2, asks for a base URL when there is none and refuses what it cannot read', () => {
    const done = read({
      swagger: '2.0', info: { title: 'Old' }, basePath: '/api', securityDefinitions: { b: { type: 'basic' } },
      paths: { '/login': { post: { security: [{ b: [] }], parameters: [{ name: 'user', in: 'formData' }, { name: 'ext', in: 'body', schema: { $ref: 'other.json#/X' } }] } } },
    })
    expect(done.requests[0]!.request).toMatchObject({ url: '{{baseUrl}}/api/login', bodyType: 'form', body: 'user=string', auth: { type: 'basic' } })
    expect(done.notes.join()).toContain('set {{baseUrl}}')
    const kept = read({ openapi: '3.0.0', servers: [{ url: 'http://{{base}}' }], paths: { '/a/{{b}}': { get: {} } } })
    expect(kept.requests[0]!.request.url).toBe('http://{{base}}/a/{{b}}')
    expect(() => fromFile('openapi: 3.0.0\ninfo: {}')).toThrow('YAML')
    expect(() => fromFile('{"openapi":"4.0"}')).toThrow('OpenAPI 3')
    expect(() => fromFile('{}')).toThrow('Postman')
  })
})

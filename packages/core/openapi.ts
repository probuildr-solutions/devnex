// OpenAPI 3 and Swagger 2 descriptions (JSON) into saved requests. Nothing is fetched: only
// references inside the file are followed.
import { fromHar } from './har.ts'
import { RequestSpec, VARIABLE_NAME, type SavedRequestInput } from '../contracts/http.ts'
import { fromCollection, type Imported } from './collection.ts'

const MAX_REQUESTS = 500
const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const

type Json = Record<string, unknown>
const object = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {})
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const variable = (name: string) => {
  const safe = name.replace(/[^A-Za-z0-9_.-]/g, '_')
  return `{{${VARIABLE_NAME.test(safe) ? safe : `v_${safe}`.slice(0, 64)}}}`
}

function reader(root: Json) {
  /** Follows `#/…` references; anything else comes back empty. */
  const follow = (value: unknown): Json => {
    let at = object(value)
    for (let hops = 0; typeof at.$ref === 'string'; hops++) {
      if (hops > 16 || !at.$ref.startsWith('#/')) return {}
      let next: unknown = root
      for (const part of at.$ref.slice(2).split('/')) {
        const key = part.replace(/~1/g, '/').replace(/~0/g, '~')
        next = Object.hasOwn(object(next), key) ? object(next)[key] : undefined
      }
      at = object(next)
    }
    return at
  }

  /** An example value for a schema. The budget stops schemas that multiply themselves. */
  let budget = 0
  const sample = (raw: unknown, depth: number): unknown => {
    const schema = follow(raw)
    if (schema.example !== undefined) return schema.example
    if (schema.default !== undefined) return schema.default
    if (list(schema.enum).length) return list(schema.enum)[0]
    if (depth > 5 || --budget < 0) return null
    if (list(schema.allOf).length) return Object.assign({}, ...list(schema.allOf).map((s) => object(sample(s, depth + 1))))
    const either = list(schema.oneOf)[0] ?? list(schema.anyOf)[0]
    if (either) return sample(either, depth + 1)
    if (schema.type === 'array') return [sample(schema.items, depth + 1)]
    if (schema.type === 'object' || schema.properties) {
      return Object.fromEntries(Object.entries(object(schema.properties)).map(([k, v]) => [k, sample(v, depth + 1)]))
    }
    if (schema.type === 'integer' || schema.type === 'number') return 0
    if (schema.type === 'boolean') return false
    return 'string'
  }
  return { follow, sample: (schema: unknown) => ((budget = 300), sample(schema, 0)) }
}

export function fromOpenApi(root: Json): Imported {
  const { follow, sample } = reader(root)
  const two = text(root.swagger).startsWith('2')
  if (!two && !text(root.openapi).startsWith('3')) throw new Error('Only OpenAPI 3 and Swagger 2 descriptions can be imported')
  const collection = (text(object(root.info).title).trim() || 'Imported').slice(0, 128)
  const notes = new Set<string>()
  const hosts = new Set<string>()
  const requests: SavedRequestInput[] = []
  const host = (url: string) => {
    const found = /^https?:\/\/([^/?#]+)/i.exec(url)?.[1]
    if (found) hosts.add(found)
  }

  const address = (servers: unknown): string => {
    let url: string
    if (two) {
      const scheme = list(root.schemes).includes('http') && !list(root.schemes).includes('https') ? 'http' : 'https'
      url = text(root.host) ? `${scheme}://${text(root.host)}${text(root.basePath)}` : text(root.basePath)
    } else {
      const server = object(list(servers)[0])
      url = text(server.url).replace(/(?<!\{)\{([^{}]+)\}(?!\})/g, (_, name: string) => text(object(object(server.variables)[name]).default) || variable(name))
    }
    url = url.replace(/\/+$/, '')
    if (!/^(https?:\/\/|\{\{)/i.test(url)) {
      notes.add('set {{baseUrl}} in an environment to the server’s address')
      url = `{{baseUrl}}${url && !url.startsWith('/') ? '/' : ''}${url}`
    }
    host(url)
    return url
  }

  const auth = (security: unknown): RequestSpec['auth'] => {
    const name = Object.keys(object(list(security)[0]))[0]
    if (!name) return { type: 'none' }
    const schemes = object(two ? root.securityDefinitions : object(root.components).securitySchemes)
    const scheme = follow(schemes[name])
    const kind = text(scheme.type)
    const http = text(scheme.scheme).toLowerCase()
    if (kind === 'basic' || (kind === 'http' && http === 'basic')) return { type: 'basic', username: '{{username}}', password: '{{password}}' }
    if (kind === 'http' && http === 'bearer') return { type: 'bearer', token: '{{token}}' }
    if (kind === 'apiKey' && text(scheme.name) && (scheme.in === 'header' || scheme.in === 'query')) {
      return { type: 'apikey', name: text(scheme.name), value: '{{apiKey}}', in: scheme.in }
    }
    if (kind === 'oauth2') {
      const flows = object(scheme.flows)
      const client = two ? (scheme.flow === 'application' ? scheme : undefined) : flows.clientCredentials
      const code = two ? (scheme.flow === 'accessCode' ? scheme : undefined) : flows.authorizationCode
      const flow = object(client ?? code)
      if (client || code) {
        host(text(flow.tokenUrl))
        return {
          type: 'oauth2', grant: client ? 'client_credentials' : 'authorization_code',
          tokenUrl: text(flow.tokenUrl), authUrl: text(flow.authorizationUrl),
          clientId: '{{clientId}}', clientSecret: client ? '{{clientSecret}}' : '',
          scope: list(object(list(security)[0])[name]).map(text).join(' '), clientAuth: 'header', redirectPort: 0,
        }
      }
    }
    notes.add(`the “${name.slice(0, 40)}” sign-in method is not supported`)
    return { type: 'none' }
  }

  for (const [path, rawItem] of Object.entries(object(root.paths))) {
    const item = follow(rawItem)
    for (const method of METHODS) {
      if (!item[method]) continue
      if (requests.length >= MAX_REQUESTS) {
        notes.add(`only the first ${MAX_REQUESTS} requests were read`)
        break
      }
      const operation = object(item[method])
      const name = (text(operation.summary).trim() || text(operation.operationId) || `${method.toUpperCase()} ${path}`).slice(0, 128)

      // The operation's parameters replace the path's of the same name and place.
      const parameters = new Map<string, Json>()
      for (const raw of [...list(item.parameters), ...list(operation.parameters)]) {
        const p = follow(raw)
        parameters.set(`${text(p.in)}:${text(p.name)}`, p)
      }
      let url = address(operation.servers ?? item.servers ?? root.servers) + path.replace(/(?<!\{)\{([^{}]+)\}(?!\})/g, (_, n: string) => variable(n))
      const headers: [string, string][] = []
      const query: string[] = []
      const fields: Json[] = []
      let body = ''
      let bodyType: RequestSpec['bodyType'] = 'none'
      let schema: unknown
      for (const p of parameters.values()) {
        const key = text(p.name)
        if (p.in === 'body') schema = p.schema
        else if (p.in === 'formData') fields.push(p)
        else if (p.in !== 'path' && !p.required) notes.add('optional parameters were left out')
        else if (p.in === 'query') query.push(`${encodeURIComponent(key)}=${variable(key)}`)
        else if (p.in === 'header') headers.push([key, variable(key)])
      }
      if (query.length) url += `?${query.join('&')}`

      const content = object(follow(operation.requestBody).content)
      const types = Object.keys(content)
      const json = types.find((t) => /json/i.test(t))
      const form = types.find((t) => t.startsWith('application/x-www-form-urlencoded'))
      const chosen = follow(content[json ?? form ?? ''])
      const example = chosen.example ?? follow(Object.values(object(chosen.examples))[0]).value
      const value = json || form ? (example ?? sample(chosen.schema)) : schema ? sample(schema) : undefined
      const pairs = (entries: [string, unknown][]) =>
        entries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(typeof v === 'object' ? JSON.stringify(v) : String(v))}`).join('&')
      if (form || fields.length) {
        bodyType = 'form'
        body = pairs(form ? Object.entries(object(value)) : fields.map((f) => [text(f.name), f.default ?? 'string']))
        if (fields.some((f) => f.type === 'file')) notes.add('file uploads are not supported')
      } else if (value !== undefined) {
        bodyType = 'json'
        body = JSON.stringify(value, null, 2)
      } else if (types.length) notes.add('bodies other than JSON and forms were left out')

      const parsed = RequestSpec.safeParse({
        method: method.toUpperCase(), url, headers, body, bodyType, auth: auth(operation.security ?? root.security),
      })
      if (!parsed.success) {
        notes.add(`“${name.slice(0, 40)}” was skipped: it is too large or malformed`)
        continue
      }
      const tag = text(list(operation.tags)[0]).trim()
      requests.push({ collection: (tag ? `${collection} / ${tag}` : collection).slice(0, 128), name, request: parsed.data })
    }
  }
  // Sending uses the variables of the selected environment, so where they would go matters.
  if (hosts.size) notes.add(`requests go to ${[...hosts].slice(0, 5).join(', ')}: check that before sending`)
  return { collection, requests, notes: [...notes] }
}

/** Either kind of file the Import button accepts. */
export function fromFile(source: string): Imported {
  const content = source.replace(/^\uFEFF/, '')
  let root: Json
  try {
    root = object(JSON.parse(content))
  } catch {
    if (/^(openapi|swagger)\s*:/m.test(content)) throw new Error('OpenAPI in YAML cannot be read yet: convert the file to JSON')
    throw new Error('That file is not JSON')
  }
  if (root.openapi || root.swagger) return fromOpenApi(root)
  return root.log ? fromHar(root) : fromCollection(content)
}

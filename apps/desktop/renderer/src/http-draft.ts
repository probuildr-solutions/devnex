// The composer edits text; this turns it into a request and back.
import { format, formatCapture, parse, parseCaptures } from '../../../../packages/core/assertions.ts'
import type { RequestSpec } from '../../../../packages/contracts/http.ts'

export type OAuthDraft = Omit<Extract<RequestSpec['auth'], { type: 'oauth2' }>, 'type'>
const emptyOAuth: OAuthDraft = { grant: 'client_credentials', tokenUrl: '', authUrl: '', clientId: '', clientSecret: '', scope: '', clientAuth: 'header', redirectPort: 0 }

export interface HttpDraft {
  method: RequestSpec['method']
  url: string
  headers: string
  body: string
  bodyType: RequestSpec['bodyType']
  auth: RequestSpec['auth']['type']
  oauth: OAuthDraft
  keyName: string
  keyValue: string
  keyIn: 'header' | 'query'
  token: string
  username: string
  password: string
  followRedirects: boolean
  verifyTls: boolean
  /** One check per line, see packages/core/assertions.ts. */
  checks: string
  /** One per line: values to save from the response. */
  captures: string
  /** Chosen for this request; a new one has none. */
  environmentId?: string
  /** Set when the draft came from a saved request. */
  savedId?: string
  name: string
  collection: string
}

export const emptyDraft: HttpDraft = {
  method: 'GET', url: '', headers: '', body: '', bodyType: 'none', auth: 'none', token: '', username: '', password: '',
  keyName: '', keyValue: '', keyIn: 'header', oauth: emptyOAuth,
  followRedirects: true, verifyTls: true, checks: '', captures: '', name: '', collection: '',
}

export function toSpec(draft: HttpDraft): RequestSpec {
  const headers = draft.headers
    .split('\n')
    .map((line) => line.trim())
    // A leading # switches a header off without deleting it.
    .filter((line) => line && !line.startsWith('#'))
    .map((line): [string, string] => {
      const colon = line.indexOf(':')
      return colon < 0 ? [line, ''] : [line.slice(0, colon).trim(), line.slice(colon + 1).trim()]
    })
  const auth: RequestSpec['auth'] =
    draft.auth === 'bearer' ? { type: 'bearer', token: draft.token }
    : draft.auth === 'basic' ? { type: 'basic', username: draft.username, password: draft.password }
    : draft.auth === 'apikey' ? { type: 'apikey', name: draft.keyName, value: draft.keyValue, in: draft.keyIn }
    : draft.auth === 'oauth2' ? { type: 'oauth2', ...draft.oauth }
    : { type: 'none' }
  const { method, url, body, bodyType, followRedirects, verifyTls } = draft
  return { method, url, headers, body, bodyType, auth, followRedirects, verifyTls, assertions: parse(draft.checks).assertions, captures: parseCaptures(draft.captures).captures }
}

export function fromSpec(spec: RequestSpec, saved?: { id: string; name: string; collection: string; environmentId?: string }): HttpDraft {
  const { auth } = spec
  let oauth = emptyOAuth
  if (auth.type === 'oauth2') {
    const { type: _, ...settings } = auth
    oauth = settings
  }
  return {
    ...emptyDraft,
    oauth,
    method: spec.method, url: spec.url, body: spec.body, bodyType: spec.bodyType,
    followRedirects: spec.followRedirects, verifyTls: spec.verifyTls,
    // Requests saved before checks existed have none.
    checks: (spec.assertions ?? []).map(format).join('\n'),
    captures: (spec.captures ?? []).map(formatCapture).join('\n'),
    headers: spec.headers.map(([n, v]) => `${n}: ${v}`).join('\n'),
    auth: auth.type,
    token: auth.type === 'bearer' ? auth.token : '',
    username: auth.type === 'basic' ? auth.username : '',
    password: auth.type === 'basic' ? auth.password : '',
    keyName: auth.type === 'apikey' ? auth.name : '',
    keyValue: auth.type === 'apikey' ? auth.value : '',
    keyIn: auth.type === 'apikey' ? auth.in : 'header',
    savedId: saved?.id, environmentId: saved?.environmentId, name: saved?.name ?? '', collection: saved?.collection ?? '',
  }
}

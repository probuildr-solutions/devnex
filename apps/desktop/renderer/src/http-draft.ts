// The composer edits text; this turns it into a request and back.
import type { RequestSpec } from '../../../../packages/contracts/http.ts'

export interface HttpDraft {
  method: RequestSpec['method']
  url: string
  headers: string
  body: string
  bodyType: RequestSpec['bodyType']
  auth: 'none' | 'bearer' | 'basic'
  token: string
  username: string
  password: string
  followRedirects: boolean
  verifyTls: boolean
  /** Set when the draft came from a saved request. */
  savedId?: string
  name: string
  collection: string
}

export const emptyDraft: HttpDraft = {
  method: 'GET', url: '', headers: '', body: '', bodyType: 'none', auth: 'none', token: '', username: '', password: '',
  followRedirects: true, verifyTls: true, name: '', collection: '',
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
    : { type: 'none' }
  const { method, url, body, bodyType, followRedirects, verifyTls } = draft
  return { method, url, headers, body, bodyType, auth, followRedirects, verifyTls }
}

export function fromSpec(spec: RequestSpec, saved?: { id: string; name: string; collection: string }): HttpDraft {
  const { auth } = spec
  return {
    ...emptyDraft,
    method: spec.method, url: spec.url, body: spec.body, bodyType: spec.bodyType,
    followRedirects: spec.followRedirects, verifyTls: spec.verifyTls,
    headers: spec.headers.map(([n, v]) => `${n}: ${v}`).join('\n'),
    auth: auth.type,
    token: auth.type === 'bearer' ? auth.token : '',
    username: auth.type === 'basic' ? auth.username : '',
    password: auth.type === 'basic' ? auth.password : '',
    savedId: saved?.id, name: saved?.name ?? '', collection: saved?.collection ?? '',
  }
}

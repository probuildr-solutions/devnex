// A request as a curl command for a POSIX shell. Variables stay as {{names}}: nothing is filled in.
import type { RequestSpec } from '../contracts/http.ts'

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`
const TYPES = { json: 'application/json', text: 'text/plain; charset=utf-8', form: 'application/x-www-form-urlencoded' }

export function toCurl(request: RequestSpec): string {
  const parts = ['curl']
  if (request.method === 'HEAD') parts.push('-I')
  else if (request.method !== 'GET') parts.push('-X', request.method)
  if (request.followRedirects) parts.push('-L')
  if (!request.verifyTls) parts.push('-k')
  const names = new Set(request.headers.map(([n]) => n.toLowerCase()))
  for (const [name, value] of request.headers) if (name.trim()) parts.push('-H', quote(`${name}: ${value}`))
  const { auth } = request
  if (auth.type === 'bearer' && !names.has('authorization')) parts.push('-H', quote(`Authorization: Bearer ${auth.token}`))
  if (auth.type === 'basic' && !names.has('authorization')) parts.push('-u', quote(`${auth.username}:${auth.password}`))
  if (request.bodyType !== 'none') {
    if (!names.has('content-type')) parts.push('-H', quote(`Content-Type: ${TYPES[request.bodyType]}`))
    parts.push('--data-raw', quote(request.body))
  }
  const url = request.url.trim()
  parts.push(quote(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `http://${url}`))
  return parts.join(' ')
}

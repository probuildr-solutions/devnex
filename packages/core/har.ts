// A browser's HAR recording into saved requests. A recording holds everything a page loaded, so
// only the calls are kept: scripts, styles, images and fonts are left behind.
import { METHODS, RequestSpec, type SavedRequestInput } from '../contracts/http.ts'
import type { Imported } from './collection.ts'

type Json = Record<string, unknown>
const object = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {})
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(object) : [])
const text = (value: unknown): string => (typeof value === 'string' ? value : '')

const MAX_REQUESTS = 100
const ASSET_KIND = new Set(['image', 'stylesheet', 'script', 'font', 'media', 'manifest'])
const ASSET_TYPE = /^(image|font|audio|video)\/|^text\/css|javascript/i
/** Set by the engine or the connection, or a browser's session, which is not part of the request. */
const LEFT_OUT = /^(host|content-length|connection|accept-encoding|cookie)$/i

export function fromHar(root: Json): Imported {
  const entries = list(object(root.log).entries)
  const requests: SavedRequestInput[] = []
  const seen = new Set<string>()
  const hosts = new Set<string>()
  const notes = new Set<string>()
  let assets = 0, unreadable = 0, over = 0

  for (const entry of entries) {
    const request = object(entry.request)
    const url = text(request.url)
    const method = text(request.method).toUpperCase() as RequestSpec['method']
    const answered = text(object(object(entry.response).content).mimeType)
    if (ASSET_KIND.has(text(entry._resourceType)) || ASSET_TYPE.test(answered)) { assets++; continue }
    if (!/^https?:\/\//i.test(url) || !METHODS.includes(method) || method === 'OPTIONS') { unreadable++; continue }

    const headers = list(request.headers).flatMap((h): [string, string][] => {
      const name = text(h.name)
      if (/^cookie$/i.test(name)) notes.add('cookies were left out')
      return !name || name.startsWith(':') || LEFT_OUT.test(name) ? [] : [[name, text(h.value)]]
    })
    const post = object(request.postData)
    const mime = text(post.mimeType)
    let body = text(post.text)
    let bodyType: RequestSpec['bodyType'] = 'none'
    if (/multipart/i.test(mime)) {
      notes.add('multipart bodies were left out')
      body = ''
    } else if (body || list(post.params).length) {
      bodyType = /json/i.test(mime) ? 'json' : /x-www-form-urlencoded/i.test(mime) ? 'form' : 'text'
      if (!body) body = list(post.params).map((p) => `${encodeURIComponent(text(p.name))}=${encodeURIComponent(text(p.value))}`).join('&')
    }

    const same = JSON.stringify([method, url, body])
    if (seen.has(same)) continue
    seen.add(same)
    if (requests.length === MAX_REQUESTS) { over++; continue }
    const spec = RequestSpec.safeParse({ method, url, headers, body, bodyType })
    if (!spec.success) { unreadable++; continue }
    const { host, pathname } = new URL(url)
    hosts.add(host)
    // Numbered, so that running the collection keeps the order of the recording.
    requests.push({ name: `${String(requests.length + 1).padStart(2, '0')} ${method} ${pathname}`.slice(0, 128), request: spec.data })
  }

  if (!requests.length) throw new Error('That recording holds no calls to import')
  if (assets) notes.add(`${assets} page asset(s) were left out`)
  if (unreadable) notes.add(`${unreadable} call(s) could not be read`)
  if (over) notes.add(`only the first ${MAX_REQUESTS} calls were imported`)
  notes.add(`requests go to ${[...hosts].slice(0, 5).join(', ')}: check that before sending`)
  notes.add('secrets written into a URL or body are kept as they are')
  const collection = `HAR ${[...hosts][0]}`.slice(0, 128)
  return { collection, requests: requests.map((r) => ({ ...r, collection })), notes: [...notes] }
}

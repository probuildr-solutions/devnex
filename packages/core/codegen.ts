// A request as code in other languages. As with curl, {{variables}} stay as they are: nothing from
// an environment is filled in.
import type { RequestSpec } from '../contracts/http.ts'

export const TARGETS = { fetch: 'JavaScript fetch', python: 'Python requests', powershell: 'PowerShell' } as const
export type Target = keyof typeof TARGETS

const TYPES = { json: 'application/json', text: 'text/plain; charset=utf-8', form: 'application/x-www-form-urlencoded' }

/** The request as it would be sent, apart from sign-ins that are not a plain header. */
function prepare(request: RequestSpec) {
  const { auth } = request
  // One entry per name, so that every target can hold them in a table.
  const headers = new Map<string, [string, string]>()
  const add = (name: string, value: string) => {
    const key = name.toLowerCase(), had = headers.get(key)
    headers.set(key, had ? [had[0], `${had[1]}, ${value}`] : [name, value])
  }
  for (const [name, value] of request.headers) if (name.trim()) add(name.trim(), value)
  if (auth.type === 'bearer' && !headers.has('authorization')) add('Authorization', `Bearer ${auth.token}`)
  if (auth.type === 'apikey' && auth.in === 'header' && !headers.has(auth.name.trim().toLowerCase())) add(auth.name.trim(), auth.value)
  const body = request.bodyType === 'none' ? undefined : request.body
  if (request.bodyType !== 'none' && !headers.has('content-type')) add('Content-Type', TYPES[request.bodyType])
  let url = request.url.trim()
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = `http://${url}`
  if (auth.type === 'apikey' && auth.in === 'query') {
    const [path = '', ...fragment] = url.split('#')
    url = `${path}${path.includes('?') ? '&' : '?'}${encodeURIComponent(auth.name.trim())}=${auth.value}${fragment.length ? `#${fragment.join('#')}` : ''}`
  }
  const basic = auth.type === 'basic' && !headers.has('authorization') ? auth : undefined
  const notes = auth.type === 'oauth2' ? ['The OAuth 2 token is not included: add an Authorization header.'] : []
  return { url, headers: [...headers.values()], body, basic, notes }
}

/** A JSON string is also a string literal in JavaScript and in Python. */
const str = (text: string) => JSON.stringify(text)

function fetchCode(request: RequestSpec): string {
  const { url, headers, body, basic, notes } = prepare(request)
  if (!request.verifyTls) notes.push('Certificate checks were off: fetch cannot turn them off for one request.')
  const lines = [`  method: ${str(request.method)},`]
  const entries = headers.map(([n, v]) => `    ${str(n)}: ${str(v)},`)
  if (basic) entries.push(`    "Authorization": "Basic " + btoa(${str(`${basic.username}:${basic.password}`)}),`)
  if (entries.length) lines.push('  headers: {', ...entries, '  },')
  if (body !== undefined) lines.push(`  body: ${str(body)},`)
  if (!request.followRedirects) lines.push(`  redirect: "manual",`)
  return [...notes.map((n) => `// ${n}`), `const response = await fetch(${str(url)}, {`, ...lines, '});', 'console.log(response.status, await response.text());'].join('\n')
}

function pythonCode(request: RequestSpec): string {
  const { url, headers, body, basic, notes } = prepare(request)
  const lines = [`    ${str(request.method)},`, `    ${str(url)},`]
  if (headers.length) lines.push('    headers={', ...headers.map(([n, v]) => `        ${str(n)}: ${str(v)},`), '    },')
  if (body !== undefined) lines.push(`    data=${str(body)}.encode("utf-8"),`)
  if (basic) lines.push(`    auth=(${str(basic.username)}, ${str(basic.password)}),`)
  if (!request.followRedirects) lines.push('    allow_redirects=False,')
  if (!request.verifyTls) lines.push('    verify=False,')
  return [...notes.map((n) => `# ${n}`), 'import requests', '', 'response = requests.request(', ...lines, '    timeout=30,', ')', 'print(response.status_code, response.text)'].join('\n')
}

/** Single quotes keep everything literal. PowerShell takes the curly ones as quotes too. */
const ps = (text: string) => `'${text.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`

function powershellCode(request: RequestSpec): string {
  const { url, headers, body, basic, notes } = prepare(request)
  if (!request.verifyTls) notes.push('Certificate checks were off: add -SkipCertificateCheck in PowerShell 7.')
  // Windows PowerShell refuses Content-Type among the headers.
  const type = headers.find(([n]) => n.toLowerCase() === 'content-type')?.[1]
  const entries = headers.filter(([n]) => n.toLowerCase() !== 'content-type').map(([n, v]) => `  ${ps(n)} = ${ps(v)}`)
  if (basic) entries.push(`  'Authorization' = 'Basic ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(${ps(`${basic.username}:${basic.password}`)}))`)
  const out = notes.map((n) => `# ${n}`)
  if (entries.length) out.push('$headers = @{', ...entries, '}')
  const call = [`Invoke-RestMethod -Method ${request.method} -Uri ${ps(url)}`]
  if (entries.length) call.push('-Headers $headers')
  if (type !== undefined) call.push(`-ContentType ${ps(type)}`)
  if (body !== undefined) call.push(`-Body ([Text.Encoding]::UTF8.GetBytes(${ps(body)}))`)
  if (!request.followRedirects) call.push('-MaximumRedirection 0')
  return [...out, call.join(' ')].join('\n')
}

export const toCode = (target: Target, request: RequestSpec): string =>
  ({ fetch: fetchCode, python: pythonCode, powershell: powershellCode })[target](request)

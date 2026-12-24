// Checks on an HTTP response, written one per line, for example `status == 200` or `json $.items[0].id exists`.
import { VARIABLE_NAME, type Assertion, type Capture, type HttpResponseData } from '../contracts/http.ts'

export interface Outcome {
  ok: boolean
  label: string
  /** What was found, when the check failed. */
  detail?: string
}

const ALLOWED: Record<Assertion['type'], readonly Assertion['op'][]> = {
  status: ['==', '!=', '<', '>'],
  time: ['<', '>'],
  header: ['==', '!=', 'contains', 'matches', 'exists', 'missing'],
  json: ['==', '!=', 'contains', 'matches', 'exists', 'missing', '<', '>'],
  body: ['==', '!=', 'contains', 'matches'],
}
const OPS = ['==', '!=', 'contains', 'matches', 'exists', 'missing', '<', '>'] as const
const BODY_LIMIT = 200_000

export function format(a: Assertion): string {
  const target = a.type === 'header' || a.type === 'json' ? ` ${a.target}` : ''
  const value = a.op === 'exists' || a.op === 'missing' ? '' : ` ${a.value}`
  return `${a.type}${target} ${a.op}${value}`
}

/** Blank lines and lines starting with # are skipped; lines that do not make sense are reported. */
export function parse(text: string): { assertions: Assertion[]; errors: string[] } {
  const assertions: Assertion[] = []
  const errors: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const m = /^(status|time|header|json|body)(?:\s+(.*))?$/.exec(line)
    if (!m) {
      errors.push(`${line}: starts with status, time, header, json or body`)
      continue
    }
    const type = m[1] as Assertion['type']
    const needsTarget = type === 'header' || type === 'json'
    const isOp = (word: string | undefined): word is Assertion['op'] => (OPS as readonly string[]).includes(word ?? '')
    let rest = m[2] ?? ''
    let target = ''
    if (needsTarget) {
      // A path may hold spaces inside ["..."].
      const first = /^(?:[^\s[]|\["[^"]*"\]|\[\d+\])+/.exec(rest)?.[0] ?? ''
      if (first && !isOp(first)) {
        target = first
        rest = rest.slice(first.length).trim()
      }
    }
    const [word, after = ''] = rest.split(/\s+(.*)/s)
    // "status 200" means "status == 200".
    const op = isOp(word) ? word : type === 'status' && rest ? '==' : undefined
    const value = (isOp(word) ? after : rest).trim()
    const fail = (why: string) => errors.push(`${line}: ${why}`)
    if (needsTarget && !target) fail(type === 'header' ? 'needs a header name' : 'needs a path such as $.id')
    else if (!op || !(OPS as readonly string[]).includes(op)) fail('needs an operator: == != contains matches exists missing < >')
    else if (!ALLOWED[type].includes(op)) fail(`${type} cannot use ${op}`)
    else if (op !== 'exists' && op !== 'missing' && value === '') fail('needs a value')
    else if ((op === '<' || op === '>') && Number.isNaN(Number(value))) fail('needs a number')
    else if (op === 'matches' && !regex(value)) fail('is not a valid pattern')
    else assertions.push({ type, target, op, value: op === 'exists' || op === 'missing' ? '' : value })
  }
  return { assertions, errors }
}

const regex = (pattern: string) => {
  try {
    return new RegExp(pattern)
  } catch {
    return undefined
  }
}

/** `$.a.b[0]["c d"]` into steps; undefined when the path is malformed. */
function steps(path: string): (string | number)[] | undefined {
  const out: (string | number)[] = []
  let rest = path.startsWith('$') ? path.slice(1) : path
  while (rest) {
    const m = /^(?:\.?([A-Za-z0-9_$-]+)|\[(\d+)\]|\["([^"]*)"\])/.exec(rest)
    if (!m) return undefined
    out.push(m[1] ?? (m[2] !== undefined ? Number(m[2]) : m[3]!))
    rest = rest.slice(m[0].length)
  }
  return out
}

const NONE = Symbol('missing')
function pick(data: unknown, path: string): unknown {
  const way = steps(path)
  if (!way) return NONE
  let at = data
  for (const step of way) {
    if (at === null || typeof at !== 'object' || !Object.hasOwn(at, step)) return NONE
    at = (at as Record<string | number, unknown>)[step]
  }
  return at
}

const show = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v))
const cut = (s: string) => (s.length > 80 ? `${s.slice(0, 80)}…` : s)

function compare(op: Assertion['op'], actual: string | undefined, wanted: string): boolean {
  switch (op) {
    case 'exists': return actual !== undefined
    case 'missing': return actual === undefined
    case '==': return actual === wanted
    case '!=': return actual !== wanted
    case 'contains': return actual?.includes(wanted) ?? false
    case 'matches': return actual !== undefined && (regex(wanted)?.test(actual.slice(0, BODY_LIMIT)) ?? false)
    case '<': return actual !== undefined && Number(actual) < Number(wanted)
    case '>': return actual !== undefined && Number(actual) > Number(wanted)
  }
}

export function evaluate(assertions: Assertion[], response: HttpResponseData): Outcome[] {
  let json: unknown = NONE
  let parsed = false
  const body = () => {
    if (!parsed) {
      parsed = true
      try {
        json = response.body === null ? NONE : JSON.parse(response.body)
      } catch {
        json = NONE
      }
    }
    return json
  }
  return assertions.map((a) => {
    const label = format(a)
    let actual: string | undefined
    let why: string | undefined
    if (a.type === 'status') actual = String(response.status)
    else if (a.type === 'time') actual = String(Math.round(response.durationMs))
    else if (a.type === 'header') {
      const found = response.headers.filter(([n]) => n.toLowerCase() === a.target.toLowerCase()).map(([, v]) => v)
      actual = found.length ? found.join(', ') : undefined
    } else if (a.type === 'body') actual = response.body ?? undefined
    else {
      const data = body()
      if (data === NONE && response.body !== null && !steps(a.target)) why = 'the path is malformed'
      else if (data === NONE) why = response.body === null ? 'the body is not text' : 'the body is not JSON'
      else {
        const value = pick(data, a.target)
        actual = value === NONE ? undefined : show(value)
      }
    }
    if (why) return { ok: false, label, detail: why }
    const ok = compare(a.op, actual, a.value)
    return { ok, label, ...(!ok && { detail: actual === undefined ? 'not found' : `got ${cut(actual)}` }) }
  })
}

export const formatCapture = (c: Capture) => `${c.name} = ${c.from} ${c.target}`

/** One per line: `token = json $.access_token` or `id = header location`. */
export function parseCaptures(text: string): { captures: Capture[]; errors: string[] } {
  const captures: Capture[] = []
  const errors: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const m = /^(\S+?)\s*=\s*(json|header)\s+(.+)$/.exec(line)
    if (!m) errors.push(`${line}: write name = json $.path or name = header Name`)
    else if (!VARIABLE_NAME.test(m[1]!)) errors.push(`${line}: a name starts with a letter or _ and has no spaces`)
    else if (m[2] === 'json' && !steps(m[3]!)) errors.push(`${line}: the path is malformed`)
    else captures.push({ name: m[1]!, from: m[2] as Capture['from'], target: m[3]! })
  }
  return { captures, errors }
}

/** The value of each capture, or why there is none. */
export function extract(captures: Capture[], response: HttpResponseData): { name: string; value?: string; detail?: string }[] {
  let json: unknown = NONE
  try {
    if (response.body !== null) json = JSON.parse(response.body)
  } catch { /* reported per capture */ }
  return captures.map(({ name, from, target }) => {
    let value: string | undefined
    if (from === 'header') {
      value = response.headers.find(([n]) => n.toLowerCase() === target.toLowerCase())?.[1]
    } else if (json === NONE) {
      return { name, detail: 'the body is not JSON' }
    } else {
      const found = pick(json, target)
      if (found !== NONE && found !== null) value = show(found)
    }
    return value ? { name, value } : { name, detail: 'not found' }
  })
}

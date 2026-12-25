// Reads JSON Web Tokens found in a text. Nothing is verified: this shows what a token says,
// not whether it may be believed.
export interface Jwt {
  token: string
  header: Record<string, unknown>
  claims: Record<string, unknown>
}

const SHAPE = /\beyJ[A-Za-z0-9_-]{2,}\.eyJ[A-Za-z0-9_-]{2,}\.[A-Za-z0-9_-]*/g
const MAX_TOKENS = 5

function part(text: string): Record<string, unknown> | undefined {
  try {
    const bytes = Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

export function findJwts(text: string): Jwt[] {
  const found: Jwt[] = []
  for (const token of new Set(text.match(SHAPE) ?? [])) {
    const [head = '', body = ''] = token.split('.')
    const header = part(head), claims = part(body)
    if (header && claims) found.push({ token, header, claims })
    if (found.length === MAX_TOKENS) break
  }
  return found
}

const TIMES = { iat: 'Issued', nbf: 'Valid from', exp: 'Expires' } as const

/** The token's own dates in words, and whether it can be used at `now`. */
export function lifetime(claims: Record<string, unknown>, now: number): { lines: string[]; problem?: 'expired' | 'not valid yet' } {
  const at = (name: string) => {
    const value = claims[name]
    return typeof value === 'number' && Math.abs(value) < 1e11 ? value * 1000 : undefined
  }
  const lines = Object.entries(TIMES).flatMap(([name, label]) => {
    const time = at(name)
    return time === undefined ? [] : [`${label} ${new Date(time).toLocaleString()}`]
  })
  const exp = at('exp'), nbf = at('nbf')
  return { lines, problem: exp !== undefined && exp <= now ? 'expired' : nbf !== undefined && nbf > now ? 'not valid yet' : undefined }
}

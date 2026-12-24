// OAuth 2.0 tokens for API Studio: client credentials, and authorization code with PKCE.
// Tokens stay in this process, in memory; the page never receives one.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { HttpResponseData, RequestSpec } from '../../../packages/contracts/http.ts'

/** The settings of one request, with {{variables}} already filled in. */
export type OAuthSettings = Extract<RequestSpec['auth'], { type: 'oauth2' }>

export interface OAuthDeps {
  http: { call<T>(method: string, params: unknown): Promise<T> }
  /** Shows the provider's sign-in page to the user; false if they decline. */
  openBrowser(url: string): Promise<boolean>
  /** How long to wait for the user to sign in. */
  timeoutMs?: number
}

interface Token {
  access: string
  refresh?: string
  expires: number
}

export interface OAuth {
  token(settings: OAuthSettings, options: { verifyTls: boolean; signal?: AbortSignal }): Promise<string>
  /** Call when a server turns a token down, so the next request asks for a new one. */
  forget(access: string): void
  /** Every token issued, for masking before anything is shown to another service. */
  issued(): string[]
}

const webUrl = (value: string, what: string): URL => {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`The ${what} is not a valid URL`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`The ${what} must start with https:// or http://`)
  return url
}

export function createOAuth({ http, openBrowser, timeoutMs = 180_000 }: OAuthDeps): OAuth {
  const tokens = new Map<string, Token>()
  const waiting = new Map<string, Promise<Token>>()
  const issued = new Set<string>()

  async function request(settings: OAuthSettings, grant: Record<string, string>, verifyTls: boolean): Promise<Token> {
    const url = webUrl(settings.tokenUrl, 'token URL').href
    const form = new URLSearchParams(grant)
    const headers: [string, string][] = [['Content-Type', 'application/x-www-form-urlencoded'], ['Accept', 'application/json']]
    if (settings.clientAuth === 'header' && settings.clientSecret) {
      const pair = `${encodeURIComponent(settings.clientId)}:${encodeURIComponent(settings.clientSecret)}`
      headers.push(['Authorization', `Basic ${Buffer.from(pair).toString('base64')}`])
    } else {
      form.set('client_id', settings.clientId)
      if (settings.clientSecret) form.set('client_secret', settings.clientSecret)
    }
    const response = await http.call<HttpResponseData>('send', {
      executionId: randomUUID(),
      request: { method: 'POST', url, headers, body: form.toString(), followRedirects: false, verifyTls },
    })
    let answer: Record<string, unknown> = {}
    try {
      answer = JSON.parse(response.body ?? '') as Record<string, unknown>
    } catch { /* reported below */ }
    if (response.status !== 200 || typeof answer.access_token !== 'string' || !answer.access_token) {
      // Only the standard error fields are quoted: a reply may carry credentials.
      const why = [answer.error, answer.error_description].filter((v) => typeof v === 'string').join(': ').slice(0, 300)
      throw new Error(`The token request failed (${response.status})${why ? `: ${why}` : ''}`)
    }
    const seconds = Number(answer.expires_in)
    const token: Token = {
      access: answer.access_token,
      refresh: typeof answer.refresh_token === 'string' ? answer.refresh_token : undefined,
      expires: Number.isFinite(seconds) && seconds > 0 ? Date.now() + Math.max(0, seconds - 30) * 1000 : Infinity,
    }
    issued.add(token.access)
    if (token.refresh) issued.add(token.refresh)
    return token
  }

  /** Sends the user to the provider and waits on a loopback address for the code it sends back. */
  async function signIn(settings: OAuthSettings, verifyTls: boolean, signal?: AbortSignal): Promise<Token> {
    const authorize = webUrl(settings.authUrl, 'authorization URL')
    const state = randomBytes(16).toString('base64url')
    const verifier = randomBytes(32).toString('base64url')
    let finish!: (result: string | Error) => void
    const answered = new Promise<string | Error>((resolve) => (finish = resolve))
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      // Anything without our state is not the answer to this sign-in.
      if (url.pathname !== '/callback' || url.searchParams.get('state') !== state) {
        res.writeHead(404).end()
        return
      }
      const code = url.searchParams.get('code')
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' })
      res.end(code ? 'Signed in. You can close this tab and return to DevNex.' : 'Sign-in did not complete. Return to DevNex for details.')
      finish(code ?? new Error(`Sign-in was refused: ${(url.searchParams.get('error') ?? 'no code').slice(0, 200)}`))
    })
    const stop = () => finish(new Error('Sign-in cancelled'))
    signal?.addEventListener('abort', stop, { once: true })
    const timer = setTimeout(() => finish(new Error('Timed out waiting for the sign-in')), timeoutMs)
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', () => reject(new Error(`Port ${settings.redirectPort} cannot be listened on`)))
        server.listen(settings.redirectPort, '127.0.0.1', resolve)
      })
      const redirect = `http://127.0.0.1:${(server.address() as { port: number }).port}/callback`
      const query = {
        response_type: 'code', client_id: settings.clientId, redirect_uri: redirect, state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
        ...(settings.scope ? { scope: settings.scope } : {}),
      }
      for (const [key, value] of Object.entries(query)) authorize.searchParams.set(key, value)
      if (signal?.aborted || !(await openBrowser(authorize.href))) throw new Error('Sign-in cancelled')
      const code = await answered
      if (code instanceof Error) throw code
      return await request(settings, { grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier }, verifyTls)
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
      server.close()
      server.closeAllConnections()
    }
  }

  async function obtain(settings: OAuthSettings, old: Token | undefined, verifyTls: boolean, signal?: AbortSignal): Promise<Token> {
    if (settings.grant === 'client_credentials') {
      return request(settings, { grant_type: 'client_credentials', ...(settings.scope ? { scope: settings.scope } : {}) }, verifyTls)
    }
    if (old?.refresh) {
      try {
        const next = await request(settings, { grant_type: 'refresh_token', refresh_token: old.refresh }, verifyTls)
        return { ...next, refresh: next.refresh ?? old.refresh }
      } catch { /* the refresh token is spent or revoked: sign in again */ }
    }
    return signIn(settings, verifyTls, signal)
  }

  return {
    async token(settings, { verifyTls, signal }) {
      const key = JSON.stringify([settings.grant, settings.tokenUrl, settings.authUrl, settings.clientId, settings.clientSecret, settings.scope, verifyTls])
      const held = tokens.get(key)
      if (held && held.expires > Date.now()) return held.access
      // Requests sent together share one sign-in.
      let next = waiting.get(key)
      if (!next) {
        next = obtain(settings, held, verifyTls, signal).finally(() => waiting.delete(key))
        waiting.set(key, next)
      }
      const token = await next
      tokens.set(key, token)
      return token.access
    },
    forget(access) {
      for (const [key, token] of tokens) {
        // Kept, but expired: its refresh token may still work.
        if (token.access === access) tokens.set(key, { ...token, expires: 0 })
      }
    },
    issued: () => [...issued],
  }
}

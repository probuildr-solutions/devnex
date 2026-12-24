import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createOAuth, type OAuthSettings } from '../../apps/desktop/main/oauth.ts'

const settings = (patch: Partial<OAuthSettings> = {}): OAuthSettings => ({
  type: 'oauth2', grant: 'client_credentials', tokenUrl: 'https://id.test/token', authUrl: 'https://id.test/authorize',
  clientId: 'app', clientSecret: 's3cret', scope: 'read', clientAuth: 'header', redirectPort: 0, ...patch,
})

function provider(replies: object[], browser?: (url: URL) => Promise<unknown>) {
  const sent: { headers: [string, string][]; form: URLSearchParams }[] = []
  let opened: URL | undefined
  const oauth = createOAuth({
    timeoutMs: 2000,
    http: {
      call: async <T>(_method: string, params: any) => {
        sent.push({ headers: params.request.headers, form: new URLSearchParams(params.request.body) })
        const reply = replies.shift() as { status?: number }
        return { status: reply.status ?? 200, body: JSON.stringify(reply) } as T
      },
    },
    openBrowser: async (url) => {
      opened = new URL(url)
      void browser?.(opened)
      return !!browser
    },
  })
  return { oauth, sent, opened: () => opened! }
}
const options = { verifyTls: true }

describe('OAuth 2', () => {
  it('asks once with client credentials, then reuses the token until it is turned down', async () => {
    const { oauth, sent } = provider([{ access_token: 'A', expires_in: 3600 }, { access_token: 'B' }])
    expect(await oauth.token(settings(), options)).toBe('A')
    expect(await oauth.token(settings(), options)).toBe('A')
    expect(sent).toHaveLength(1)
    expect(sent[0]!.headers).toContainEqual(['Authorization', `Basic ${Buffer.from('app:s3cret').toString('base64')}`])
    expect(sent[0]!.form.toString()).toBe('grant_type=client_credentials&scope=read')
    oauth.forget('A')
    expect(await oauth.token(settings(), options)).toBe('B')
    expect(oauth.issued()).toEqual(['A', 'B'])
  })

  it('signs in with PKCE, ignores a forged callback and later refreshes', async () => {
    const { oauth, sent, opened } = provider(
      [{ access_token: 'A', refresh_token: 'R', expires_in: 1 }, { access_token: 'B', expires_in: 3600 }],
      async (url) => {
        const back = url.searchParams.get('redirect_uri')!
        expect((await fetch(`${back}?code=forged&state=wrong`)).status).toBe(404)
        await fetch(`${back}?code=C&state=${url.searchParams.get('state')}`)
      },
    )
    const pkce = settings({ grant: 'authorization_code', clientSecret: '' })
    expect(await oauth.token(pkce, options)).toBe('A')
    const verifier = sent[0]!.form.get('code_verifier')!
    expect(opened().searchParams.get('code_challenge')).toBe(createHash('sha256').update(verifier).digest('base64url'))
    expect(Object.fromEntries(sent[0]!.form)).toMatchObject({ grant_type: 'authorization_code', code: 'C', client_id: 'app' })
    // expires_in of 1s is already due for renewal.
    expect(await oauth.token(pkce, options)).toBe('B')
    expect(sent[1]!.form.get('grant_type')).toBe('refresh_token')
  })

  it('reports refusals, cancelling and bad addresses without quoting the reply', async () => {
    const refused = provider([{ status: 401, error: 'invalid_client', secret_echo: 's3cret' }])
    await expect(refused.oauth.token(settings(), options)).rejects.toThrow(/^The token request failed \(401\): invalid_client$/)
    await expect(provider([]).oauth.token(settings({ grant: 'authorization_code' }), options)).rejects.toThrow('cancelled')
    await expect(provider([]).oauth.token(settings({ tokenUrl: 'file:///etc/passwd' }), options)).rejects.toThrow('https://')
    const controller = new AbortController()
    const slow = provider([], async () => controller.abort())
    await expect(slow.oauth.token(settings({ grant: 'authorization_code' }), { ...options, signal: controller.signal })).rejects.toThrow('cancelled')
  })
})

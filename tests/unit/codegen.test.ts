import { describe, expect, it } from 'vitest'
import { RequestSpec } from '../../packages/contracts/http.ts'
import { toCode } from '../../packages/core/codegen.ts'

const spec = (patch: object) => RequestSpec.parse({ method: 'POST', url: 'http://x.test/a', ...patch })
/** Text that would end a string early if it were not escaped. */
const AWKWARD = `it's "quoted" ‘curly’ $env:PATH \`tick\`\nsecond line ✓`

/** Runs the JavaScript with a fetch that only records what it was given. */
async function sent(code: string) {
  let seen: { url: string; init: any } | undefined
  const fake = async (url: string, init: unknown) => { seen = { url, init }; return { status: 200, text: async () => '' } }
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...a: string[]) => (...a: unknown[]) => Promise<void>
  await new AsyncFunction('fetch', 'console', code)(fake, { log() {} })
  return seen!
}

describe('code generation', () => {
  it('writes JavaScript that sends exactly what was typed', async () => {
    const got = await sent(toCode('fetch', spec({ headers: [['X-A', AWKWARD], ['x-a', 'two']], bodyType: 'text', body: AWKWARD, auth: { type: 'basic', username: 'ada', password: "p'w" } })))
    expect(got.url).toBe('http://x.test/a')
    expect(got.init.body).toBe(AWKWARD)
    expect(got.init.headers).toMatchObject({ 'X-A': `${AWKWARD}, two`, Authorization: `Basic ${btoa("ada:p'w")}`, 'Content-Type': 'text/plain; charset=utf-8' })
  })
  it('keeps variables unfilled and puts an API key where it belongs', () => {
    const code = toCode('python', spec({ method: 'GET', url: '{{base}}/me', auth: { type: 'apikey', name: 'key', value: '{{apiKey}}', in: 'query' } }))
    expect(code).toContain('"http://{{base}}/me?key={{apiKey}}"')
  })
  it('doubles every kind of single quote for PowerShell', () => {
    const code = toCode('powershell', spec({ bodyType: 'json', body: "a'b‘c’d" }))
    expect(code).toContain("GetBytes('a''b‘‘c’’d')")
    expect(code).toContain("-ContentType 'application/json'")
  })
})

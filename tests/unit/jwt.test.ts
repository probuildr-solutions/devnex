import { describe, expect, it } from 'vitest'
import { findJwts, lifetime } from '../../packages/core/jwt.ts'

const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const jwt = (claims: unknown) => `${part({ alg: 'HS256' })}.${part(claims)}.c2ln`

describe('JWT reading', () => {
  it('finds tokens in a body and reads them, once each', () => {
    const token = jwt({ sub: 'ada', name: 'Åda ✓' })
    const found = findJwts(`{"access_token":"${token}","again":"${token}"}`)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ header: { alg: 'HS256' }, claims: { sub: 'ada', name: 'Åda ✓' } })
  })
  it('ignores what only looks like one', () => {
    expect(findJwts('eyJxx.eyJyy.zz and version 1.2.3')).toEqual([])
  })
  it('says when a token has expired or is not valid yet', () => {
    expect(lifetime({ exp: 100 }, 200_000).problem).toBe('expired')
    expect(lifetime({ nbf: 300 }, 200_000).problem).toBe('not valid yet')
    expect(lifetime({ iat: 100, exp: 300 }, 200_000)).toMatchObject({ problem: undefined, lines: [expect.stringContaining('Issued'), expect.stringContaining('Expires')] })
    expect(lifetime({ exp: 'soon' }, 200_000)).toEqual({ lines: [], problem: undefined })
  })
})

import { describe, expect, it } from 'vitest'
import { changes, diffLines } from '../../packages/core/diff.ts'

const show = (lines: { sign: string; text: string }[]) => lines.map((l) => `${l.sign}${l.text}`)

describe('line comparison', () => {
  it('marks what was removed and added, keeping what stayed', () => {
    expect(show(diffLines('a\nb\nc\nd', 'a\nc\nd\ne'))).toEqual([' a', '-b', ' c', ' d', '+e'])
    expect(show(diffLines('a\nold\nz', 'a\nnew\nz'))).toEqual([' a', '-old', '+new', ' z'])
  })
  it('says nothing changed for equal texts', () => {
    expect(changes('a\nb', 'a\nb')).toEqual([])
  })
  it('leaves out unchanged lines far from a change', () => {
    const lines = Array.from({ length: 20 }, (_, i) => String(i))
    const after = lines.map((l) => (l === '10' ? 'ten' : l))
    expect(show(changes(lines.join('\n'), after.join('\n')))).toEqual(
      ['gap7 unchanged line(s)', ' 7', ' 8', ' 9', '-10', '+ten', ' 11', ' 12', ' 13', 'gap6 unchanged line(s)'])
  })
  it('still answers for very large changes', () => {
    const big = (p: string) => Array.from({ length: 3000 }, (_, i) => p + i).join('\n')
    expect(diffLines(big('a'), big('b'))).toHaveLength(6000)
  })
})

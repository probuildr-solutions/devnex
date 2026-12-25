// What changed between two texts, line by line.
export interface DiffLine {
  /** 'gap' stands for unchanged lines left out; its text says how many. */
  sign: ' ' | '+' | '-' | 'gap'
  text: string
}

/** Above this many cells the changed middle is not matched line by line. */
const MAX_CELLS = 4_000_000
const CONTEXT = 3

export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split('\n'), b = after.split('\n')
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let end = 0
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  const x = a.slice(start, a.length - end), y = b.slice(start, b.length - end)
  const same = (text: string): DiffLine => ({ sign: ' ', text })
  return [...a.slice(0, start).map(same), ...middle(x, y), ...a.slice(a.length - end).map(same)]
}

function middle(a: string[], b: string[]): DiffLine[] {
  const removed = (text: string): DiffLine => ({ sign: '-', text })
  const added = (text: string): DiffLine => ({ sign: '+', text })
  if (!a.length || !b.length || a.length * b.length > MAX_CELLS) return [...a.map(removed), ...b.map(added)]
  // The longest run of lines both share, counted from the end so the walk below goes forwards.
  const width = b.length + 1
  const shared = new Uint32Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      shared[i * width + j] = a[i] === b[j] ? shared[(i + 1) * width + j + 1]! + 1 : Math.max(shared[(i + 1) * width + j]!, shared[i * width + j + 1]!)
    }
  }
  const out: DiffLine[] = []
  let i = 0, j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { out.push({ sign: ' ', text: a[i]! }); i++; j++ }
    else if (shared[(i + 1) * width + j]! >= shared[i * width + j + 1]!) out.push(removed(a[i++]!))
    else out.push(added(b[j++]!))
  }
  return [...out, ...a.slice(i).map(removed), ...b.slice(j).map(added)]
}

/** The changes with a few unchanged lines around each; empty when nothing changed. */
export function changes(before: string, after: string): DiffLine[] {
  const lines = diffLines(before, after)
  const changed = lines.flatMap((l, i) => (l.sign === ' ' ? [] : [i]))
  if (!changed.length) return []
  const keep = new Uint8Array(lines.length)
  for (const at of changed) keep.fill(1, Math.max(0, at - CONTEXT), at + CONTEXT + 1)
  const out: DiffLine[] = []
  let skipped = 0
  const gap = () => { if (skipped) out.push({ sign: 'gap', text: `${skipped} unchanged line(s)` }); skipped = 0 }
  lines.forEach((line, i) => {
    if (!keep[i]) return void skipped++
    gap()
    out.push(line)
  })
  gap()
  return out
}

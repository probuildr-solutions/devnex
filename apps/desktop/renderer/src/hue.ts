// Every connection gets a stable colour, so you can tell servers apart at a glance.
// Red and amber are left out: they mean "error" and "open transaction".
const HUES = [255, 195, 160, 300, 340, 225, 130]

export function hueFor(id: string): number {
  let sum = 0
  for (const char of id) sum = (sum * 31 + char.charCodeAt(0)) >>> 0
  return HUES[sum % HUES.length]!
}

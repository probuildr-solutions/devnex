import { describe, expect, it } from 'vitest'
import { ColumnKind, loadNative } from '../../native/index.ts'

const native = loadNative()

const frame = (seq: number, payload: Buffer) => {
  const header = Buffer.alloc(4)
  header.writeUIntLE(payload.length, 0, 3)
  header[3] = seq
  return Buffer.concat([header, payload])
}

describe('PacketFramer', () => {
  it('reassembles packets split across arbitrary chunk boundaries', () => {
    const wire = Buffer.concat([frame(0, Buffer.from('hello')), frame(1, Buffer.alloc(0)), frame(2, Buffer.from('world'))])
    const framer = new native.PacketFramer()
    const packets = [...wire].flatMap((byte) => framer.push(Buffer.from([byte])))
    expect(packets.map((p) => [p.seq, p.payload.toString()])).toEqual([[0, 'hello'], [1, ''], [2, 'world']])
  })

  it('joins payloads that continue past 16 MiB', () => {
    const framer = new native.PacketFramer()
    const packets = framer.push(Buffer.concat([frame(0, Buffer.alloc(0xffffff, 1)), frame(1, Buffer.from([2, 3]))]))
    expect(packets).toHaveLength(1)
    expect(packets[0]!.payload.length).toBe(0xffffff + 2)
  })

  it('rejects packets over the limit', () => {
    const framer = new native.PacketFramer(16)
    expect(() => framer.push(frame(0, Buffer.alloc(17)))).toThrow(/maximum/)
  })
})

describe('decodeTextRow', () => {
  const field = (text: string) => Buffer.concat([Buffer.from([Buffer.byteLength(text)]), Buffer.from(text)])

  it('decodes strings, numbers, binary and NULL', () => {
    const payload = Buffer.concat([field('héllo'), field('-12.5'), field('ab'), Buffer.from([0xfb]), field('')])
    const kinds = Uint8Array.from([ColumnKind.String, ColumnKind.Number, ColumnKind.Binary, ColumnKind.Number, ColumnKind.String])
    expect(native.decodeTextRow(payload, kinds)).toEqual(['héllo', -12.5, Buffer.from('ab'), null, ''])
  })

  it.each([
    ['length past the end', [5, 0x61]],
    ['truncated 8-byte length', [0xfe, 1, 0]],
    ['huge length', [0xfe, 255, 255, 255, 255, 255, 255, 255, 255]],
    ['missing column', []],
    ['trailing bytes', [0, 0]],
    ['invalid prefix', [0xff]],
  ])('rejects malformed input: %s', (_name, bytes) => {
    expect(() => native.decodeTextRow(Buffer.from(bytes), Uint8Array.of(0))).toThrow(/Malformed/)
  })

  it('survives random input', () => {
    let seed = 1234
    const random = (n: number) => (seed = (seed * 48271) % 0x7fffffff) % n
    for (let i = 0; i < 20_000; i++) {
      const payload = Buffer.from(Array.from({ length: random(40) }, () => random(256)))
      const kinds = Uint8Array.from({ length: random(8) }, () => random(3))
      try {
        native.decodeTextRow(payload, kinds)
      } catch (error) {
        expect((error as Error).message).toMatch(/Malformed/)
      }
      const framer = new native.PacketFramer(1024)
      try {
        framer.push(payload)
      } catch (error) {
        expect((error as Error).message).toMatch(/maximum/)
      }
    }
  })
})

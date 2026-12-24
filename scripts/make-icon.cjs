// Draws assets/icon.ico and assets/icon.png from the DevNex mark. Run with: npx electron scripts/make-icon.cjs
const { app, BrowserWindow } = require('electron')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')

// Small sizes drop the fine detail and thicken the lines so the mark stays readable.
const svg = (size) => {
  const small = size <= 32
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 256 256">
  <path d="M52 8H248V204L204 248H8V52Z" fill="#07141f" stroke="#4fd6ff" stroke-width="${small ? 14 : 5}"/>
  ${small ? '' : '<path d="M248 68V8H188M8 188V248H68" fill="none" stroke="#8fe6ff" stroke-width="11"/><path d="M62 8h52" stroke="#e85cc4" stroke-width="11"/>'}
  <g fill="none" stroke="#4fd6ff" stroke-width="${small ? 22 : 12}" stroke-linejoin="round">
    <path d="M128 46 199 87v82l-71 41-71-41V87Z" opacity="0.6"/>
    <path d="M128 128V46M128 128l71 41M128 128l-71 41"/>
  </g>
  <circle cx="128" cy="128" r="${small ? 36 : 27}" fill="#dff8ff"/>
</svg>`
}

/** An .ico is a directory followed by one PNG per size. */
function ico(images) {
  const head = Buffer.alloc(6 + images.length * 16)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(images.length, 4)
  let offset = head.length
  images.forEach(({ size, png }, i) => {
    const at = 6 + i * 16
    head.writeUInt8(size % 256, at)
    head.writeUInt8(size % 256, at + 1)
    head.writeUInt16LE(1, at + 4)
    head.writeUInt16LE(32, at + 6)
    head.writeUInt32LE(png.length, at + 8)
    head.writeUInt32LE(offset, at + 12)
    offset += png.length
  })
  return Buffer.concat([head, ...images.map((i) => i.png)])
}

app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false })
  await window.loadURL('data:text/html,<title>icon</title>')
  const render = async (size) => {
    const source = `data:image/svg+xml;base64,${Buffer.from(svg(size)).toString('base64')}`
    const url = await window.webContents.executeJavaScript(`new Promise((done, fail) => {
      const image = new Image()
      image.onload = () => {
        const canvas = Object.assign(document.createElement('canvas'), { width: ${size}, height: ${size} })
        canvas.getContext('2d').drawImage(image, 0, 0, ${size}, ${size})
        done(canvas.toDataURL('image/png'))
      }
      image.onerror = fail
      image.src = ${JSON.stringify(source)}
    })`)
    return Buffer.from(url.split(',')[1], 'base64')
  }
  const images = []
  for (const size of [16, 24, 32, 48, 64, 128, 256]) images.push({ size, png: await render(size) })
  const out = join(__dirname, '..', 'assets')
  writeFileSync(join(out, 'icon.ico'), ico(images))
  writeFileSync(join(out, 'icon.png'), await render(1024))
  app.quit()
})

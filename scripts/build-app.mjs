import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { copyFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
process.chdir(resolve(import.meta.dirname, '..'))
for (const name of ['main', 'preload', 'db-host', 'http-host', 'ssh-host']) {
  await build({
    entryPoints: [`apps/desktop/${name}/index.ts`],
    outfile: `dist/${name}/index.cjs`,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    minify: true,
    sourcemap: false,
    logLevel: 'warning',
  })
}
const vite = join(dirname(require.resolve('vite/package.json')), 'bin', 'vite.js')
execFileSync(process.execPath, [vite, 'build'], { stdio: 'inherit' })
for (const icon of ['icon.ico', 'icon.png']) copyFileSync(`assets/${icon}`, `dist/${icon}`)
console.log('App bundles -> dist/')

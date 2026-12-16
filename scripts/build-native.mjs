import { spawnSync, execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, dirname, join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..')
const buildDir = join(root, 'build', 'native')
const env = { ...process.env }
const args = [
  'compile',
  '--directory', join(root, 'native'),
  '--out', buildDir,
  `--CDNODE_ADDON_API_DIR=${dirname(require.resolve('node-addon-api/package.json')).replaceAll('\\', '/')}`,
]

// On Windows, use the CMake that ships with Visual Studio when none is on PATH.
if (process.platform === 'win32' && spawnSync('cmake', ['--version'], { env }).error) {
  const vswhere = join(process.env['ProgramFiles(x86)'], 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
  const installs = JSON.parse(
    execFileSync(vswhere, ['-all', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-format', 'json']).toString(),
  )
  const found = installs
    .sort((a, b) => b.installationVersion.localeCompare(a.installationVersion, undefined, { numeric: true }))
    .map((i) => join(i.installationPath, 'Common7', 'IDE', 'CommonExtensions', 'Microsoft', 'CMake', 'CMake', 'bin'))
    .find((dir) => existsSync(join(dir, 'cmake.exe')))
  if (!found) throw new Error('CMake not found. Install the Visual Studio "Desktop development with C++" workload.')
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH'
  env[pathKey] = `${found}${delimiter}${env[pathKey]}`
}

const cli = join(dirname(require.resolve('cmake-js/package.json')), 'bin', 'cmake-js')
const result = spawnSync(process.execPath, [cli, ...args], { stdio: 'inherit', env })
if (result.status !== 0) process.exit(result.status ?? 1)

const candidates = readdirSync(buildDir, { recursive: true }).filter((f) => String(f).endsWith('devnex_native.node'))
if (!candidates.length) throw new Error('Native build produced no devnex_native.node')
mkdirSync(join(root, 'dist', 'native'), { recursive: true })
copyFileSync(join(buildDir, String(candidates[0])), join(root, 'dist', 'native', 'devnex_native.node'))
console.log('Native addon -> dist/native/devnex_native.node')

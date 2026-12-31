#!/usr/bin/env node
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const desktopDir = path.resolve(__dirname, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(desktopDir, 'package.json'), 'utf8'))
const version = pkg.version

const candidateAsars = [
  path.join(desktopDir, 'release', 'win-unpacked', 'resources', 'app.asar'),
  path.join(desktopDir, 'release', 'linux-unpacked', 'resources', 'app.asar'),
]

const sourceAsar = candidateAsars.find((p) => fs.existsSync(p))
if (!sourceAsar) {
  console.error('[build-asar] 未找到 app.asar，请先执行 npm --prefix desktop run build:win 或 build:linux')
  process.exit(1)
}

function readInstalledVersion(pkgName) {
  try {
    const p = path.join(desktopDir, 'node_modules', pkgName, 'package.json')
    return JSON.parse(fs.readFileSync(p, 'utf8')).version
  } catch {
    return 'unknown'
  }
}

const nativeCompat = [
  `el${readInstalledVersion('electron')}`,
  `bs${readInstalledVersion('better-sqlite3')}`,
  `np${readInstalledVersion('node-pty')}`,
].join('-')

const outName = `bot-chat-app-${version}.asar.gz`
const outPath = path.join(desktopDir, 'release', outName)

const gzip = zlib.createGzip({ level: zlib.constants.Z_BEST_COMPRESSION })
const hash = crypto.createHash('sha256')
const outStream = fs.createWriteStream(outPath)

await pipeline(
  fs.createReadStream(sourceAsar),
  gzip,
  async function* (source) {
    for await (const chunk of source) {
      hash.update(chunk)
      yield chunk
    }
  },
  outStream,
)

const rawBytes = fs.statSync(sourceAsar).size
const gzBytes = fs.statSync(outPath).size
const sha256 = hash.digest('hex')

console.log(`[build-asar] Source:        ${sourceAsar} (${(rawBytes / 1024 / 1024).toFixed(2)} MB)`)
console.log(`[build-asar] Output:        ${outPath} (${(gzBytes / 1024 / 1024).toFixed(2)} MB)`)
console.log(`[build-asar] SHA-256:       ${sha256}`)
console.log(`[build-asar] Native-Compat: ${nativeCompat}`)

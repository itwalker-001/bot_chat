const { execFileSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

/**
 * When cross-building a Windows x64 package from Linux/macOS, swap in the official
 * prebuilt better-sqlite3 native addon for Windows x64 Electron ABI 133 (Electron 35)
 * inside app.asar.unpacked so local dev node_modules remains untouched.
 */
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return
  if (process.platform === 'win32') return

  const pkg = JSON.parse(
    fs.readFileSync(path.join(context.packager.projectDir, 'node_modules/better-sqlite3/package.json'), 'utf8'),
  )
  const version = pkg.version
  const abi = '133' // Electron 35.x
  const arch = 'x64'
  const filename = `better-sqlite3-v${version}-electron-v${abi}-win32-${arch}.tar.gz`
  const url = `https://github.com/WiseLibs/better-sqlite3/releases/download/v${version}/${filename}`

  const cacheRoot =
    process.env.BOT_CHAT_WIN_PREBUILD_CACHE ||
    process.env.XDG_CACHE_HOME ||
    path.join(os.homedir(), '.cache')
  const cacheDir = path.join(cacheRoot, 'bot-chat-win-prebuilds')
  fs.mkdirSync(cacheDir, { recursive: true })
  const tarball = path.join(cacheDir, filename)

  // Migrate legacy tmp cache if present so we never re-download unnecessarily
  const legacyTarball = path.join(os.tmpdir(), 'bot-chat-win-prebuilds', filename)
  if (!fs.existsSync(tarball) && fs.existsSync(legacyTarball)) {
    fs.copyFileSync(legacyTarball, tarball)
    console.log(`[afterPack] Reused legacy cached prebuild -> ${tarball}`)
  }

  if (fs.existsSync(tarball)) {
    console.log(`[afterPack] Using cached Windows prebuild: ${tarball}`)
  } else {
    console.log(`[afterPack] Downloading ${url}`)
    const tmpTarball = `${tarball}.part-${process.pid}`
    try {
      execFileSync('curl', ['-fsSL', '-o', tmpTarball, url], { stdio: 'inherit' })
      fs.renameSync(tmpTarball, tarball)
    } catch (err) {
      fs.rmSync(tmpTarball, { force: true })
      throw err
    }
  }

  const extractDir = path.join(cacheDir, `extract-${version}-v${abi}`)
  fs.rmSync(extractDir, { recursive: true, force: true })
  fs.mkdirSync(extractDir, { recursive: true })
  execFileSync('tar', ['-xzf', tarball, '-C', extractDir], { stdio: 'inherit' })

  const winNode = path.join(extractDir, 'build/Release/better_sqlite3.node')
  if (!fs.existsSync(winNode)) {
    throw new Error(`[afterPack] Expected prebuild not found at ${winNode}`)
  }

  const unpackedTarget = path.join(
    context.appOutDir,
    'resources/app.asar.unpacked/node_modules/better-sqlite3/build/Release/better_sqlite3.node',
  )
  fs.mkdirSync(path.dirname(unpackedTarget), { recursive: true })
  fs.copyFileSync(winNode, unpackedTarget)
  console.log(`[afterPack] Injected Windows better_sqlite3.node (${fs.statSync(unpackedTarget).size} bytes)`)
}

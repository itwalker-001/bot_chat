#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const desktopDir = path.resolve(__dirname, '..')
const cacheRoot = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache')

const env = {
  ...process.env,
  ELECTRON_CACHE: process.env.ELECTRON_CACHE || path.join(cacheRoot, 'electron'),
  ELECTRON_BUILDER_CACHE: process.env.ELECTRON_BUILDER_CACHE || path.join(cacheRoot, 'electron-builder'),
  BOT_CHAT_WIN_PREBUILD_CACHE: process.env.BOT_CHAT_WIN_PREBUILD_CACHE || cacheRoot,
}

let shimDir = null

try {
  // On non-Windows hosts without system Wine (or when avoiding Wine overhead),
  // reuse electron-builder's built-in pure-JS UninstallerReader to extract the
  // NSIS uninstaller stub instead of spawning Wine.
  if (process.platform !== 'win32' && !env.ELECTRON_BUILDER_WINE_TOOLSET_DIR) {
    shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-nsis-uninstaller-'))
    const binDir = path.join(shimDir, 'bin')
    fs.mkdirSync(binDir, { recursive: true })
    fs.mkdirSync(path.join(shimDir, 'wine-home'), { recursive: true })
    fs.mkdirSync(path.join(shimDir, 'lib'), { recursive: true })

    const nsisUtilPath = path.join(
      desktopDir,
      'node_modules',
      'app-builder-lib',
      'out',
      'targets',
      'nsis',
      'nsisUtil.js',
    )
    const wineShimPath = path.join(binDir, 'wine')
    const shimScript = [
      `#!${process.execPath}`,
      `const path = require('node:path')`,
      `const { UninstallerReader } = require(${JSON.stringify(nsisUtilPath)})`,
      `const installerPath = process.argv[2]`,
      `if (!installerPath) {`,
      `  console.error('[build-win] Missing NSIS stub installer path')`,
      `  process.exit(1)`,
      `}`,
      `const uninstallerPath = path.join(path.dirname(installerPath), path.basename(installerPath, 'exe') + '__uninstaller.exe')`,
      `UninstallerReader.exec(installerPath, uninstallerPath).catch((err) => {`,
      `  console.error('[build-win] UninstallerReader failed:', err)`,
      `  process.exit(1)`,
      `})`,
      '',
    ].join('\n')

    fs.writeFileSync(wineShimPath, shimScript, { mode: 0o755 })
    env.ELECTRON_BUILDER_WINE_TOOLSET_DIR = shimDir
  }

  const builderBin = path.join(
    desktopDir,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder',
  )
  const extraArgs = process.argv.slice(2)
  const result = spawnSync(builderBin, ['--win', '--x64', ...extraArgs], {
    cwd: desktopDir,
    env,
    stdio: 'inherit',
  })

  if (result.error) {
    throw result.error
  }
  process.exit(result.status ?? 1)
} finally {
  if (shimDir) {
    fs.rmSync(shimDir, { recursive: true, force: true })
  }
}

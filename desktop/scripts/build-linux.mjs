#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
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
}

const builderBin = path.join(desktopDir, 'node_modules', '.bin', 'electron-builder')
const extraArgs = process.argv.slice(2)
const result = spawnSync(builderBin, ['--linux', 'deb', '--x64', ...extraArgs], {
  cwd: desktopDir,
  env,
  stdio: 'inherit',
})

if (result.error) {
  throw result.error
}
process.exit(result.status ?? 1)

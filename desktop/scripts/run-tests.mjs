import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const testsDir = path.join(desktopDir, 'tests')

function resolveElectronBinary() {
  try {
    const bin = require('electron')
    if (typeof bin === 'string' && fs.existsSync(bin)) {
      return bin
    }
  } catch {
    // Fall back to current node binary if electron is not installed
  }
  return process.execPath
}

const filters = process.argv.slice(2).filter((arg) => !arg.startsWith('-'))
const allTestFiles = fs
  .readdirSync(testsDir)
  .filter((name) => name.endsWith('.test.mjs'))
  .sort()

const selected = filters.length
  ? allTestFiles.filter((name) => filters.some((f) => name.toLowerCase().includes(f.toLowerCase())))
  : allTestFiles

if (selected.length === 0) {
  console.error(`No test files matched filters: ${filters.join(', ')}`)
  process.exit(1)
}

const runtimeBin = resolveElectronBinary()
const usingElectron = runtimeBin !== process.execPath
const env = {
  ...process.env,
  ...(usingElectron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
}

console.log(
  `Running ${selected.length} test suite(s) via ${usingElectron ? 'Electron Node runtime' : 'system Node'}...\n`,
)

let passed = 0
let failed = 0
const failures = []
const suiteStart = Date.now()

for (const fileName of selected) {
  const fullPath = path.join(testsDir, fileName)
  const start = Date.now()
  const res = spawnSync(runtimeBin, ['--experimental-strip-types', '--no-warnings', fullPath], {
    cwd: desktopDir,
    env,
    encoding: 'utf8',
  })
  const elapsed = Date.now() - start
  if (res.status === 0) {
    passed += 1
    console.log(`  PASS  ${fileName} (${elapsed}ms)`)
  } else {
    failed += 1
    console.log(`  FAIL  ${fileName} (${elapsed}ms, exit=${res.status ?? 'signal'})`)
    failures.push({
      fileName,
      stdout: res.stdout || '',
      stderr: res.stderr || '',
      error: res.error ? String(res.error) : '',
    })
  }
}

const totalMs = Date.now() - suiteStart
console.log(`\nSummary: ${passed} passed, ${failed} failed, ${selected.length} total (${totalMs}ms)`)

if (failures.length > 0) {
  console.log('\n--- Failure Details ---')
  for (const f of failures) {
    console.log(`\n[${f.fileName}]`)
    if (f.error) console.log(f.error)
    if (f.stdout.trim()) console.log(f.stdout.trim())
    if (f.stderr.trim()) console.log(f.stderr.trim())
  }
  process.exit(1)
}

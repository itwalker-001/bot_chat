import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')

/**
 * Bundles and evaluates a TypeScript source file in CommonJS mode for Node tests.
 * Uses esbuild so internal relative `.ts` imports always resolve automatically
 * without fragile per-file manual `mod.require` stubs.
 *
 * @param {string} relativePath Path relative to `baseUrl` (default: `desktop/tests/`)
 * @param {{ baseUrl?: string | URL, mocks?: Record<string, unknown> }} [options]
 */
export function loadTs(relativePath, options = {}) {
  const baseUrl = options.baseUrl ?? new URL('../', import.meta.url)
  const entryPath = fileURLToPath(new URL(relativePath, baseUrl))
  const { outputFiles } = buildSync({
    entryPoints: [entryPath],
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'cjs',
    write: false,
  })
  const mocks = options.mocks ?? {}
  const customRequire = (id) => {
    if (Object.prototype.hasOwnProperty.call(mocks, id)) {
      return mocks[id]
    }
    return require(id)
  }
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, customRequire)
  return mod.exports
}

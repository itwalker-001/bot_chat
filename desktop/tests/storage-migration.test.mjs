import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { buildSync } = require('esbuild')

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-migration-bundle-'))

function loadTs(relPath) {
  const outName = relPath.replace(/[^a-zA-Z0-9]/g, '_') + '.cjs'
  const outFile = path.join(bundleDir, outName)
  buildSync({
    entryPoints: [path.resolve(__dirname, relPath)],
    outfile: outFile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron', 'better-sqlite3', 'ssh2', 'node-pty'],
  })
  return require(outFile)
}

const { BootstrapStorage } = loadTs('../src/main/storage/bootstrap.ts')
const { CliRelayStore } = loadTs('../src/main/storage/cli-relay-store.ts')
const { BotFileStore } = loadTs('../src/main/storage/file-store.ts')

process.on('exit', () => {
  fs.rmSync(bundleDir, { recursive: true, force: true })
})

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chat-migration-test-'))
  try {
    return fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('BootstrapStorage move migration preserves cli-relays.json and all BotChat data subdirs', () => {
  withTempDir((root) => {
    const userDataDir = path.join(root, 'userData')
    const initialDataDir = path.join(root, 'data-old')
    const targetDataDir = path.join(root, 'data-new')

    const bootstrap = new BootstrapStorage(userDataDir, initialDataDir)
    bootstrap.ensureSubdirs()

    const cipher = {
      encrypt: (plain) => `enc:${Buffer.from(plain).toString('base64')}`,
      decrypt: (stored) => Buffer.from(stored.replace(/^enc:/, ''), 'base64').toString('utf-8'),
    }
    const relayStore = new CliRelayStore(bootstrap.getDataDir(), cipher)
    relayStore.save('local', 'claude-code', {
      activeProfileId: 'relay-1',
      relays: [
        {
          id: 'relay-1',
          name: 'My Claude Relay',
          baseUrl: 'https://relay.example.com',
          secret: 'sk-test-secret',
          models: ['claude-sonnet-4-5'],
          enabled: true,
        },
      ],
    })

    // Seed other dataDir files/dirs
    fs.writeFileSync(path.join(initialDataDir, 'hosts.json'), JSON.stringify({ hosts: [] }), 'utf-8')
    const claudeCfgDir = relayStore.getClaudeRelayConfigDir('local', 'relay-1')
    fs.writeFileSync(path.join(claudeCfgDir, 'settings.json'), '{"ok":true}', 'utf-8')
    fs.mkdirSync(path.join(initialDataDir, 'pi-backups', 'local'), { recursive: true })
    fs.writeFileSync(path.join(initialDataDir, 'pi-backups', 'local', 'backup.json'), '{}', 'utf-8')
    fs.mkdirSync(path.join(initialDataDir, 'attachments'), { recursive: true })
    fs.writeFileSync(path.join(initialDataDir, 'attachments', 'a.txt'), 'hello', 'utf-8')
    fs.mkdirSync(path.join(initialDataDir, 'runtime'), { recursive: true })
    fs.writeFileSync(path.join(initialDataDir, 'runtime', 'helper.sh'), '#!/bin/sh', 'utf-8')

    // Also add an unrelated file to verify we do NOT blindly copy arbitrary user files
    fs.writeFileSync(path.join(initialDataDir, 'unrelated.txt'), 'leave-me', 'utf-8')

    const res = bootstrap.applyDataDirChange(
      targetDataDir,
      'move',
      () => {},
      () => {
        relayStore.reload(bootstrap.getDataDir())
      },
    )

    assert.equal(res.ok, true)
    assert.equal(res.dataDir, path.resolve(targetDataDir))

    // Verify CliRelayStore still has the migrated adapter config and secret
    const resolved = relayStore.getResolvedConfig('local', 'claude-code')
    assert.equal(resolved.activeProfileId, 'relay-1')
    assert.equal(resolved.relays.length, 1)
    assert.equal(resolved.relays[0].name, 'My Claude Relay')
    assert.equal(resolved.relays[0].secret, 'sk-test-secret')

    // Verify all BotChat subdirs were migrated
    assert.equal(fs.existsSync(path.join(targetDataDir, 'cli-relays.json')), true)
    assert.equal(fs.existsSync(path.join(targetDataDir, 'hosts.json')), true)
    assert.equal(
      fs.readFileSync(path.join(targetDataDir, 'claude-relay-configs', 'local', 'relay-1', 'settings.json'), 'utf-8'),
      '{"ok":true}',
    )
    assert.equal(fs.existsSync(path.join(targetDataDir, 'pi-backups', 'local', 'backup.json')), true)
    assert.equal(fs.readFileSync(path.join(targetDataDir, 'attachments', 'a.txt'), 'utf-8'), 'hello')
    assert.equal(fs.existsSync(path.join(targetDataDir, 'runtime', 'helper.sh')), true)
    assert.equal(fs.existsSync(path.join(targetDataDir, 'unrelated.txt')), false)
  })
})

test('BotFileStore.hydrateAttachmentPreview resolves migrated image and file attachments from old dataDir paths', () => {
  withTempDir((root) => {
    const oldDataDir = path.join(root, 'old-data')
    const newDataDir = path.join(root, 'new-data')
    fs.mkdirSync(path.join(newDataDir, 'attachments'), { recursive: true })
    fs.writeFileSync(path.join(newDataDir, 'attachments', 'abc-shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    fs.writeFileSync(path.join(newDataDir, 'attachments', 'def-spec.pdf'), Buffer.from('%PDF-1.4'))

    const fileStore = new BotFileStore(newDataDir)

    const hydratedImg = fileStore.hydrateAttachmentPreview({
      id: 'abc',
      kind: 'image',
      name: 'shot.png',
      mimeType: 'image/png',
      size: 4,
      path: path.join(oldDataDir, 'attachments', 'abc-shot.png'),
    })
    assert.equal(hydratedImg.path, path.resolve(newDataDir, 'attachments', 'abc-shot.png'))
    assert.ok(hydratedImg.previewDataUrl && hydratedImg.previewDataUrl.includes('abc-shot.png'))

    const hydratedFile = fileStore.hydrateAttachmentPreview({
      id: 'def',
      kind: 'file',
      name: 'spec.pdf',
      mimeType: 'application/pdf',
      size: 8,
      path: path.join(oldDataDir, 'attachments', 'def-spec.pdf'),
    })
    assert.equal(hydratedFile.path, path.resolve(newDataDir, 'attachments', 'def-spec.pdf'))
    assert.equal(hydratedFile.previewDataUrl, undefined)
  })
})

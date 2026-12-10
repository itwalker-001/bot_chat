import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { promisify } from 'util'
import type { AdapterCapabilities, AdapterHealth, ModelOption } from '../../shared/events'
import type { EngineId, HostConfig, ThinkingLevel } from '../../shared/types'
import { expandTilde, resolveExecutable, resolveLoginShellPath, unwrapWindowsCmdShim } from '../runtime/path-resolver'
import { BaseAgentAdapter, shellQuote } from './base-adapter'

const execFileAsync = promisify(execFile)

const ALLOWED_EFFORTS: ThinkingLevel[] = ['low', 'medium', 'high', 'xhigh']

const FALLBACK_CODEX_MODELS: ModelOption[] = [
  { id: 'gpt-5.2-codex', provider: 'codex', modelId: 'gpt-5.2-codex', label: 'GPT-5.2 Codex', reasoning: true, supportedEfforts: ALLOWED_EFFORTS },
  { id: 'gpt-5.1-codex', provider: 'codex', modelId: 'gpt-5.1-codex', label: 'GPT-5.1 Codex', reasoning: true, supportedEfforts: ALLOWED_EFFORTS },
  { id: 'o3', provider: 'codex', modelId: 'o3', label: 'o3', reasoning: true, supportedEfforts: ['low', 'medium', 'high'] },
]

interface CodexCatalogJson {
  models?: Array<{
    slug?: string
    display_name?: string
    supported_reasoning_levels?: Array<{ effort?: string }>
  }>
}

function parseCodexCatalog(raw: string): ModelOption[] {
  try {
    const parsed = JSON.parse(raw) as CodexCatalogJson
    const out: ModelOption[] = []
    for (const m of parsed.models ?? []) {
      const slug = m.slug?.trim()
      if (!slug) continue
      const label = (m.display_name?.trim() || slug).split(' · ')[0].trim() || slug
      const efforts = (m.supported_reasoning_levels ?? [])
        .map((r) => r.effort)
        .filter((e): e is ThinkingLevel => ALLOWED_EFFORTS.includes(e as ThinkingLevel))
      out.push({
        id: slug,
        provider: 'codex',
        modelId: slug,
        label,
        reasoning: efforts.length > 0,
        supportedEfforts: efforts.length > 0 ? efforts : undefined,
      })
    }
    return out
  } catch {
    return []
  }
}

function parseTomlStringValue(toml: string, key: string): string | undefined {
  const re = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]+)"`, 'm')
  const match = toml.match(re)
  return match?.[1]?.trim()
}

/**
 * Shared Codex CLI surface (health check, model catalog, capabilities).
 * All runtime conversation handling lives in CodexAppServerAdapter; the legacy
 * `codex exec --json` implementation was removed once app-server became the only
 * registered Codex engine.
 */
export abstract class CodexBaseAdapter extends BaseAgentAdapter {
  readonly id: EngineId = 'codex'

  getCapabilities(): AdapterCapabilities {
    return {
      streaming: true,
      sessionResume: true,
      terminalAttach: true,
      customModelId: true,
      toolApproval: false,
      hotModelSwitch: false,
    }
  }

  async checkHealth(host: HostConfig): Promise<AdapterHealth> {
    if (host.kind === 'remote') {
      if (!this.sshPool || !this.sshPool.isConnected(host.id)) {
        return { available: false, reason: '远程 SSH 主机未连接' }
      }
      try {
        const pathPrefix = await this.buildRemotePathPrefix(host.id)
        const res = await this.sshPool.execCommand(host.id, `bash -lc ${shellQuote(`${pathPrefix}command -v codex`)}`, 8000)
        const binPath = res.stdout.trim().split('\n').pop()?.trim() || ''
        if (res.code !== 0 || !binPath) {
          return { available: false, reason: res.stderr.trim() || '远端主机未安装 codex CLI' }
        }
        return { available: true, binaryPath: binPath, version: 'codex (remote)' }
      } catch (err) {
        return { available: false, reason: err instanceof Error ? err.message : String(err) }
      }
    }

    const bin = resolveExecutable('codex')
    if (!bin) {
      return { available: false, reason: '未在 PATH 中找到 codex 可执行文件' }
    }
    try {
      const cmd = unwrapWindowsCmdShim(bin, ['--version'])
      const { stdout } = await execFileAsync(cmd.command, cmd.args, {
        timeout: 5000,
        shell: cmd.shell,
        windowsHide: true,
        env: { ...process.env, PATH: resolveLoginShellPath() },
      })
      return { available: true, binaryPath: bin, version: stdout.trim() }
    } catch {
      return { available: true, binaryPath: bin, version: 'Codex CLI' }
    }
  }

  async listModels(host: HostConfig): Promise<ModelOption[]> {
    if (host.kind === 'remote') {
      if (!this.sshPool || !this.sshPool.isConnected(host.id)) return FALLBACK_CODEX_MODELS
      try {
        const cfgRes = await this.sshPool.execCommand(host.id, 'cat ~/.codex/config.toml 2>/dev/null', 6000)
        if (cfgRes.code === 0 && cfgRes.stdout.trim()) {
          const catalogPath = parseTomlStringValue(cfgRes.stdout, 'model_catalog_json')
          if (catalogPath) {
            const catRes = await this.sshPool.execCommand(host.id, `cat "${catalogPath}" 2>/dev/null`, 6000)
            if (catRes.code === 0 && catRes.stdout.trim()) {
              const models = parseCodexCatalog(catRes.stdout)
              if (models.length > 0) return models
            }
          }
          const configuredModel = parseTomlStringValue(cfgRes.stdout, 'model')
          if (configuredModel) {
            return [
              { id: configuredModel, provider: 'codex', modelId: configuredModel, label: configuredModel, reasoning: true, supportedEfforts: ALLOWED_EFFORTS },
              ...FALLBACK_CODEX_MODELS.filter((m) => m.id !== configuredModel),
            ]
          }
        }
      } catch {
        // fallback
      }
      return FALLBACK_CODEX_MODELS
    }

    const configPath = path.join(os.homedir(), '.codex', 'config.toml')
    if (fs.existsSync(configPath)) {
      try {
        const toml = fs.readFileSync(configPath, 'utf-8')
        const catalogPath = parseTomlStringValue(toml, 'model_catalog_json')
        if (catalogPath) {
          const expanded = expandTilde(catalogPath)
          if (fs.existsSync(expanded)) {
            const models = parseCodexCatalog(fs.readFileSync(expanded, 'utf-8'))
            if (models.length > 0) return models
          }
        }
        const configuredModel = parseTomlStringValue(toml, 'model')
        if (configuredModel) {
          return [
            { id: configuredModel, provider: 'codex', modelId: configuredModel, label: configuredModel, reasoning: true, supportedEfforts: ALLOWED_EFFORTS },
            ...FALLBACK_CODEX_MODELS.filter((m) => m.id !== configuredModel),
          ]
        }
      } catch {
        // fallback
      }
    }
    return FALLBACK_CODEX_MODELS
  }
}

import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Plus,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { RelayBrandIcon } from './ModelFields'
import {
  OFFICIAL_PROFILE_ID,
  type ClaudeAuthHeaderMode,
  type CliAdapterRelayConfig,
  type CliAdapterRelayDraft,
  type CliRelayEngine,
  type CliRelayProfileDraft,
} from '@shared/cli-relay'
import type { HostConfig } from '@shared/types'
import { Tooltip } from './Tooltip'

const ENGINE_META: Record<
  CliRelayEngine,
  {
    name: string
    officialDesc: string
    isolationHint: string
    urlPlaceholder: string
    modelsPlaceholder: string
    micuPreset: {
      name: string
      baseUrl: string
      models: string[]
      authHeaderMode?: ClaudeAuthHeaderMode
    }
  }
> = {
  'claude-code': {
    name: 'Claude Code',
    officialDesc: '使用宿主机 ~/.claude 官方 OAuth 登录态，Bot Chat 会自动屏蔽全局中转环境变量，保证官方模式纯净可用。',
    isolationHint:
      '中转站会话使用独立 CLAUDE_CONFIG_DIR 与 --settings 隔离运行，无需执行 claude auth logout，官方账号始终完整保留。遵循中转站规范，不会自动发送探活检测请求。',
    urlPlaceholder: 'https://www.micuapi.ai（不带 /v1）',
    modelsPlaceholder: '每行一个模型 ID；留空则自动提供默认模型与 sonnet / opus / haiku 别名',
    micuPreset: {
      name: '米醋 Claude',
      baseUrl: 'https://www.micuapi.ai',
      models: [],
      authHeaderMode: 'api-key',
    },
  },
  gemini: {
    name: 'Gemini CLI',
    officialDesc: '使用宿主机 Google 账号 OAuth 登录态，启动时通过 GEMINI_CLI_AUTH_OVERRIDE=oauth-personal 隔离 ~/.gemini/.env。',
    isolationHint:
      '中转站会话按进程注入 GEMINI_CLI_AUTH_OVERRIDE=gemini-api-key、GOOGLE_GEMINI_BASE_URL 与 GEMINI_API_KEY，不改写 ~/.gemini/.env 与 settings.json，官方与中转可同时运行。',
    urlPlaceholder: 'https://www.micuapi.ai（不带 /v1）',
    modelsPlaceholder: '每行一个模型 ID，例如：\ngemini-3.8-flash\ngemini-2.5-pro',
    micuPreset: {
      name: '米醋 Gemini',
      baseUrl: 'https://www.micuapi.ai',
      models: ['gemini-3.8-flash'],
    },
  },
  codex: {
    name: 'Codex',
    officialDesc: '使用宿主机 Codex 官方登录态；官方模式在会话启动时选用内置 OpenAI 提供方，不改写宿主机配置。',
    isolationHint: '中转站通过 codex app-server 的进程级配置覆盖设置独立的 OpenAI Responses 提供方及 API Key，不改写 ~/.codex/config.toml；官方账号保持可用。中转站需支持 Responses API。',
    urlPlaceholder: 'https://example.com/v1（支持 /responses 的 Base URL）',
    modelsPlaceholder: '每行一个模型 ID，例如：\ngpt-5.2-codex\ngpt-5.1-codex',
    micuPreset: {
      name: '米醋 Codex',
      baseUrl: 'https://www.micuapi.ai/v1',
      models: [],
    },
  },
  agy: {
    name: 'Antigravity',
    officialDesc: '使用宿主机 Antigravity 官方登录态，启动时通过 --settings {"modelProvider":""} 显式走官方通道。',
    isolationHint:
      '中转站会话按进程注入 --settings {"modelProvider":"gemini"} 与 GOOGLE_GEMINI_BASE_URL / GEMINI_API_KEY，无需 sudo，不写 /etc/antigravity/admin_settings.json，官方账号完整保留。',
    urlPlaceholder: 'https://www.micuapi.ai（不带 /v1）',
    modelsPlaceholder:
      '每行一个模型 ID（支持带 -low/-medium/-high/-xhigh 档位后缀），例如：\ngemini-4-neon-low\ngemini-4-neon-medium\ngemini-4-neon-high\ngemini-4-neon-xhigh',
    micuPreset: {
      name: '米醋 Antigravity',
      baseUrl: 'https://www.micuapi.ai',
      models: [
        'gemini-4-neon-low',
        'gemini-4-neon-medium',
        'gemini-4-neon-high',
        'gemini-4-neon-xhigh',
        'gemini-4-hydrogen-low',
        'gemini-4-hydrogen-medium',
        'gemini-4-hydrogen-high',
        'gemini-4-hydrogen-xhigh',
        'gemini-4-carbon-low',
        'gemini-4-carbon-medium',
        'gemini-4-carbon-high',
      ],
    },
  },
}

function makeRelayId(prefix = 'relay'): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`
}

function emptyRelay(engine: CliRelayEngine, index: number): CliRelayProfileDraft {
  return {
    id: makeRelayId('relay'),
    name: `中转站 ${index + 1}`,
    baseUrl: '',
    enabled: true,
    secret: '',
    hasSecret: false,
    models: [],
    ...(engine === 'claude-code' ? { authHeaderMode: 'api-key' as const } : {}),
  }
}

function toDraft(config: CliAdapterRelayConfig): CliAdapterRelayDraft {
  return {
    officialEnabled: config.officialEnabled !== false,
    activeProfileId: config.activeProfileId || OFFICIAL_PROFILE_ID,
    coexistInModelPicker: config.coexistInModelPicker !== false,
    relays: config.relays.map((r) => ({
      id: r.id,
      name: r.name,
      baseUrl: r.baseUrl,
      enabled: r.enabled !== false,
      secret: '',
      hasSecret: r.hasSecret,
      models: [...r.models],
      ...(r.authHeaderMode ? { authHeaderMode: r.authHeaderMode } : {}),
      ...(r.defaultSonnetModel ? { defaultSonnetModel: r.defaultSonnetModel } : {}),
      ...(r.defaultOpusModel ? { defaultOpusModel: r.defaultOpusModel } : {}),
      ...(r.defaultHaikuModel ? { defaultHaikuModel: r.defaultHaikuModel } : {}),
    })),
  }
}

function parseModelsText(raw: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of raw.split(/[\r\n,]+/)) {
    const trimmed = part.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

export function CliAdapterRelayPanel({
  host,
  engine,
  open,
  onSaved,
}: {
  host: HostConfig | undefined
  engine: CliRelayEngine
  open: boolean
  onSaved?: (engine: CliRelayEngine) => void
}) {
  const meta = ENGINE_META[engine]
  const [draft, setDraft] = useState<CliAdapterRelayDraft>({
    officialEnabled: true,
    activeProfileId: OFFICIAL_PROFILE_ID,
    coexistInModelPicker: true,
    relays: [],
  })
  const [savedSnapshot, setSavedSnapshot] = useState<string>('')
  const [diagnostics, setDiagnostics] = useState<CliAdapterRelayConfig['diagnostics']>(undefined)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [fetchingRelayId, setFetchingRelayId] = useState<string | null>(null)
  const [visibleSecrets, setVisibleSecrets] = useState<Record<string, boolean>>({})
  const [modelsTextMap, setModelsTextMap] = useState<Record<string, string>>({})
  const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'warning'; text: string } | null>(null)

  const isRemoteDisconnected = !!host && host.kind === 'remote' && host.status !== 'connected'

  useEffect(() => {
    if (!open || !host) return
    let cancelled = false
    setNotice(null)
    setVisibleSecrets({})
    setLoading(true)
    window.desktopApi.cliRelay
      .get(host.id, engine)
      .then((cfg) => {
        if (cancelled) return
        const nextDraft = toDraft(cfg)
        setDraft(nextDraft)
        setSavedSnapshot(JSON.stringify(nextDraft))
        setDiagnostics(cfg.diagnostics)
        setModelsTextMap(Object.fromEntries(nextDraft.relays.map((r) => [r.id, r.models.join('\n')])))
      })
      .catch((err) => {
        if (!cancelled) {
          setNotice({ tone: 'error', text: `读取配置失败：${err instanceof Error ? err.message : String(err)}` })
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [host?.id, host?.status, engine, open])

  const isDirty = useMemo(() => JSON.stringify(draft) !== savedSnapshot, [draft, savedSnapshot])

  const enabledRelays = useMemo(() => draft.relays.filter((r) => r.enabled !== false), [draft.relays])

  const validationError = useMemo(() => {
    if (!draft.officialEnabled && enabledRelays.length === 0) {
      return '至少需启用官方账号或启用一个中转站'
    }
    const names = new Set<string>()
    for (const relay of draft.relays) {
      const name = relay.name.trim()
      if (!name) return '中转站名称不能为空'
      if (name === '官方') return '中转站名称不能为「官方」'
      if (names.has(name)) return `中转站名称「${name}」重复`
      names.add(name)
      const url = relay.baseUrl.trim()
      if (!/^https?:\/\/[^\s/]+(?:\/[^\s]*)?$/i.test(url)) {
        return `「${name}」请输入有效的 HTTP(S) Base URL`
      }
      if (!relay.hasSecret && !relay.secret.trim()) {
        return `请填写「${name}」的 API Key`
      }
    }
    return ''
  }, [draft])

  function updateRelay(id: string, patch: Partial<CliRelayProfileDraft>) {
    setDraft((prev) => ({
      ...prev,
      relays: prev.relays.map((r) => (r.id === id ? { ...r, ...patch } : r)),
    }))
  }

  function addBlankRelay() {
    const next = emptyRelay(engine, draft.relays.length)
    setDraft((prev) => ({ ...prev, relays: [...prev.relays, next] }))
    setModelsTextMap((prev) => ({ ...prev, [next.id]: '' }))
    setNotice(null)
  }

  function addMicuPreset() {
    const preset = meta.micuPreset
    const existingNames = new Set(draft.relays.map((r) => r.name.trim()))
    let name = preset.name
    let suffix = 2
    while (existingNames.has(name)) {
      name = `${preset.name} ${suffix++}`
    }
    const next: CliRelayProfileDraft = {
      id: makeRelayId('micu'),
      name,
      baseUrl: preset.baseUrl,
      enabled: true,
      secret: '',
      hasSecret: false,
      models: [...preset.models],
      ...(preset.authHeaderMode ? { authHeaderMode: preset.authHeaderMode } : {}),
    }
    setDraft((prev) => ({ ...prev, relays: [...prev.relays, next] }))
    setModelsTextMap((prev) => ({ ...prev, [next.id]: next.models.join('\n') }))
    setNotice(engine === 'codex'
      ? { tone: 'warning', text: `已添加「${name}」预设。请先确认米醋的 Codex Responses API 地址及可用模型 ID，再填入 API Key 和模型后保存；预设地址尚未验证连通性。` }
      : { tone: 'success', text: `已添加「${name}」预设，请填入 API Key 后保存生效。` })
  }

  function removeRelay(id: string) {
    setDraft((prev) => {
      const nextRelays = prev.relays.filter((r) => r.id !== id)
      const nextEnabledRelays = nextRelays.filter((r) => r.enabled !== false)
      const nextOfficialEnabled = nextEnabledRelays.length === 0 ? true : prev.officialEnabled
      let nextActive = prev.activeProfileId === id ? OFFICIAL_PROFILE_ID : prev.activeProfileId
      if (!nextOfficialEnabled && nextActive === OFFICIAL_PROFILE_ID && nextEnabledRelays.length > 0) {
        nextActive = nextEnabledRelays[0].id
      }
      return {
        ...prev,
        officialEnabled: nextOfficialEnabled,
        activeProfileId: nextActive,
        relays: nextRelays,
      }
    })
    setModelsTextMap((prev) => {
      const copy = { ...prev }
      delete copy[id]
      return copy
    })
  }

  async function saveDraft(nextDraft: CliAdapterRelayDraft, successMessage?: string) {
    if (!host) return
    setSaving(true)
    setNotice(null)
    try {
      const saved = await window.desktopApi.cliRelay.save(host.id, engine, nextDraft)
      const normalized = toDraft(saved)
      setDraft(normalized)
      setSavedSnapshot(JSON.stringify(normalized))
      setDiagnostics(saved.diagnostics)
      setModelsTextMap(Object.fromEntries(normalized.relays.map((r) => [r.id, r.models.join('\n')])))
      setVisibleSecrets({})
      const activeName =
        normalized.activeProfileId === OFFICIAL_PROFILE_ID
          ? '官方账号'
          : (normalized.relays.find((r) => r.id === normalized.activeProfileId)?.name ?? '官方账号')
      setNotice({
        tone: 'success',
        text: successMessage ?? `已保存并生效：${host.name} · ${meta.name} 当前默认使用「${activeName}」（官方账号已保留）。`,
      })
      onSaved?.(engine)
    } catch (err) {
      setNotice({ tone: 'error', text: `保存失败：${err instanceof Error ? err.message : String(err)}` })
    } finally {
      setSaving(false)
    }
  }

  function handleToggleOfficialEnabled(nextEnabled: boolean) {
    if (!nextEnabled && enabledRelays.length === 0) {
      setNotice({ tone: 'warning', text: '请先启用至少一个中转站后，再停用官方账号。' })
      return
    }
    let nextActive = draft.activeProfileId
    if (!nextEnabled && nextActive === OFFICIAL_PROFILE_ID && enabledRelays.length > 0) {
      nextActive = enabledRelays[0].id
    }
    const nextDraft: CliAdapterRelayDraft = {
      ...draft,
      officialEnabled: nextEnabled,
      activeProfileId: nextActive,
    }
    setDraft(nextDraft)
    const msg = nextEnabled
      ? `已启用 ${meta.name} 官方账号（模型列表中将恢复显示官方模型）。`
      : `已停用 ${meta.name} 官方账号（模型列表中不再显示官方模型，宿主机官方登录态仍完整保留）。`
    if (!isDirty && !validationError && host) {
      void saveDraft(nextDraft, msg)
    } else {
      setNotice({ tone: 'warning', text: `${msg} 请点击右下角「保存并生效」。` })
    }
  }

  function handleToggleRelayEnabled(relayId: string, nextEnabled: boolean) {
    const target = draft.relays.find((r) => r.id === relayId)
    if (!target) return
    const nextRelays = draft.relays.map((r) => (r.id === relayId ? { ...r, enabled: nextEnabled } : r))
    const remainingEnabled = nextRelays.filter((r) => r.enabled !== false)
    if (!nextEnabled && !draft.officialEnabled && remainingEnabled.length === 0) {
      setNotice({ tone: 'warning', text: '至少需保持官方账号或一个中转站处于启用状态。' })
      return
    }
    let nextActive = draft.activeProfileId
    if (!nextEnabled && nextActive === relayId) {
      nextActive = draft.officialEnabled ? OFFICIAL_PROFILE_ID : (remainingEnabled[0]?.id ?? OFFICIAL_PROFILE_ID)
    }
    const nextDraft: CliAdapterRelayDraft = {
      ...draft,
      activeProfileId: nextActive,
      relays: nextRelays,
    }
    setDraft(nextDraft)
    const relayName = target.name.trim() || '该中转站'
    const msg = nextEnabled
      ? `已启用中转站「${relayName}」（模型列表中将显示其模型）。`
      : `已停用中转站「${relayName}」（配置与密钥继续保留，模型列表中暂不显示）。`
    if (!isDirty && !validationError && host) {
      void saveDraft(nextDraft, msg)
    } else {
      setNotice({ tone: 'warning', text: `${msg} 请点击右下角「保存并生效」。` })
    }
  }

  function handleSelectActiveProfile(profileId: string) {
    if (profileId === OFFICIAL_PROFILE_ID && !draft.officialEnabled) return
    if (profileId !== OFFICIAL_PROFILE_ID) {
      const target = draft.relays.find((r) => r.id === profileId)
      if (!target || target.enabled === false) return
    }
    if (draft.activeProfileId === profileId) return
    const nextDraft: CliAdapterRelayDraft = { ...draft, activeProfileId: profileId }
    setDraft(nextDraft)
    // If there are no other unsaved edits and config is valid, apply the switch immediately!
    const targetName =
      profileId === OFFICIAL_PROFILE_ID
        ? '官方账号'
        : (nextDraft.relays.find((r) => r.id === profileId)?.name ?? '中转站')
    if (!isDirty && !validationError && host) {
      void saveDraft(nextDraft, `已将 ${meta.name} 默认配置切换为「${targetName}」（官方账号保留不受影响）。`)
    } else {
      setNotice({ tone: 'warning', text: `已选中「${targetName}」为默认，请点击右下角「保存并生效」。` })
    }
  }

  async function handleFetchGeminiModels(relay: CliRelayProfileDraft) {
    if (!host || (engine !== 'gemini' && engine !== 'agy')) return
    if (!relay.baseUrl.trim()) {
      setNotice({ tone: 'warning', text: '请先填写 Base URL 再拉取模型列表。' })
      return
    }
    setFetchingRelayId(relay.id)
    setNotice(null)
    try {
      const ids = await window.desktopApi.cliRelay.fetchGeminiModels({
        hostId: host.id,
        engine,
        baseUrl: relay.baseUrl,
        secret: relay.secret,
        relayId: relay.hasSecret ? relay.id : undefined,
      })
      if (ids.length === 0) {
        setNotice({ tone: 'warning', text: '接口返回空模型列表，请手动填写模型广场中的模型名称。' })
        return
      }
      const merged = Array.from(new Set([...relay.models, ...ids]))
      updateRelay(relay.id, { models: merged })
      setModelsTextMap((prev) => ({ ...prev, [relay.id]: merged.join('\n') }))
      setNotice({ tone: 'success', text: `已从 /v1beta/models 拉取 ${ids.length} 个模型并合并到列表。` })
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      setFetchingRelayId(null)
    }
  }

  const activeName =
    draft.activeProfileId === OFFICIAL_PROFILE_ID
      ? '官方账号'
      : (draft.relays.find((r) => r.id === draft.activeProfileId)?.name ?? '官方账号')

  return (
    <>
      <div className="pi-relay-scroll">
        {loading ? (
          <div className="pi-relay-loading">
            <Loader2 size={18} className="spin" />
            <span>
              正在读取 {host?.name ?? '目标主机'} 的 {meta.name} 配置…
            </span>
          </div>
        ) : (
          <div className="pi-relay-form">
            {isRemoteDisconnected && (
              <div className="pi-relay-banner is-warning">
                <AlertTriangle size={14} />
                <span>当前远程主机尚未连接，配置仍可在本地保存，待连接后立即对远端会话生效。</span>
              </div>
            )}

            <div className="pi-relay-banner is-info">
              <ShieldCheck size={14} />
              <span>{meta.isolationHint}</span>
            </div>

            {diagnostics?.agyAdminSettingsConflict && (
              <div className="pi-relay-banner is-warning">
                <AlertTriangle size={14} />
                <span>
                  检测到目标主机存在系统级 <code>{diagnostics.agyAdminSettingsPath}</code> 且已开启 <code>gateway.enabled</code>
                  。企业级系统配置优先级高于 CLI 参数，可能会覆盖「官方账号」模式；如需官方与中转共存，请先备份并移除该系统文件。
                </span>
              </div>
            )}

            {diagnostics?.geminiEnvDetected && (
              <div className="pi-relay-banner is-success">
                <CheckCircle2 size={14} />
                <span>
                  检测到宿主机存在 <code>~/.gemini/.env</code> 中转配置；Bot Chat 已做进程级环境变量隔离，切换「官方账号」时不会被其干扰。
                </span>
              </div>
            )}

            {diagnostics?.claudeSettingsEnvDetected && (
              <div className="pi-relay-banner is-success">
                <CheckCircle2 size={14} />
                <span>
                  检测到宿主机 <code>~/.claude/settings.json</code> 含中转配置；Bot Chat 已通过 <code>--settings</code> 覆盖隔离，官方与中转可独立切换。
                </span>
              </div>
            )}

            {/* Built-in Official Profile (always preserved, toggleable enable/disable) */}
            <section
              className={`pi-relay-card cli-profile-card ${draft.officialEnabled && draft.activeProfileId === OFFICIAL_PROFILE_ID ? 'is-selected' : ''} ${!draft.officialEnabled ? 'is-disabled-official' : ''}`}
            >
              <div className="pi-relay-card-head">
                <div className="pi-relay-key-badge">
                  <ShieldCheck size={14} />
                  <span>官方账号（永久保留）</span>
                  <span className="cli-source-pill is-official">官方</span>
                  {!draft.officialEnabled ? (
                    <span className="pi-relay-key-label-tag">未启用</span>
                  ) : draft.activeProfileId === OFFICIAL_PROFILE_ID ? (
                    <span className="pi-relay-secret-saved-tag">当前默认</span>
                  ) : null}
                </div>
                <div className="cli-relay-card-actions">
                  <Tooltip content={
                      enabledRelays.length === 0 && draft.officialEnabled
                        ? '请先启用至少一个中转站后再停用官方账号'
                        : draft.officialEnabled
                          ? '关闭后将在模型列表中隐藏官方模型，宿主机官方登录态仍保留'
                          : '开启后将在模型列表中显示官方模型'
                    }><label
                    className={`cli-official-switch ${enabledRelays.length === 0 && draft.officialEnabled ? 'is-locked' : ''}`}

                  >
                    <input
                      type="checkbox"
                      checked={draft.officialEnabled}
                      disabled={saving || (enabledRelays.length === 0 && draft.officialEnabled)}
                      onChange={(e) => handleToggleOfficialEnabled(e.target.checked)}
                    />
                    <span>启用官方</span>
                  </label></Tooltip>
                  <button
                    type="button"
                    className={
                      draft.officialEnabled && draft.activeProfileId === OFFICIAL_PROFILE_ID
                        ? 'button-secondary pi-relay-compact-btn is-active-switch'
                        : 'button-primary pi-relay-compact-btn'
                    }
                    disabled={!draft.officialEnabled || draft.activeProfileId === OFFICIAL_PROFILE_ID || saving}
                    onClick={() => handleSelectActiveProfile(OFFICIAL_PROFILE_ID)}
                  >
                    {draft.officialEnabled && draft.activeProfileId === OFFICIAL_PROFILE_ID ? (
                      <>
                        <Check size={13} /> 已启用为默认
                      </>
                    ) : (
                      '切换为官方'
                    )}
                  </button>
                </div>
              </div>
              <p className="cli-profile-desc">
                {draft.officialEnabled
                  ? meta.officialDesc
                  : '官方账号当前已停用：模型选择器将隐藏官方模型与「官方」标签，宿主机原有官方登录态保持不动，随时可重新开启。'}
              </p>
              <label className="cli-coexist-toggle">
                <input
                  type="checkbox"
                  checked={draft.coexistInModelPicker}
                  onChange={(e) => setDraft((prev) => ({ ...prev, coexistInModelPicker: e.target.checked }))}
                />
                <span>
                  <strong>在模型选择器中同时显示所有已启用来源的模型</strong>
                  <small>开启后，可在不同 Bot 或标签页中同时并发混用已启用的来源；关闭则仅显示当前默认方案的模型。</small>
                </span>
              </label>
            </section>

            {/* Custom Relay Profiles */}
            <section className="pi-relay-section">
              <div className="pi-relay-section-head">
                <div className="pi-relay-section-title">
                  <h4>自定义中转站</h4>
                  <span className="pi-relay-count-pill">{draft.relays.length} 个中转站</span>
                </div>
                <div className="cli-relay-head-actions">
                  <button
                    type="button"
                    className="button-secondary pi-relay-compact-btn"
                    onClick={addMicuPreset}
                  >
                    <img className="relay-brand-logo" src="./micu-logo.png" alt="" style={{ width: 14, height: 14 }} />
                    添加米醋预设
                  </button>
                  <button
                    type="button"
                    className="button-secondary pi-relay-compact-btn"
                    onClick={addBlankRelay}
                  >
                    <Plus size={14} /> 添加中转站
                  </button>
                </div>
              </div>

              {draft.relays.length === 0 ? (
                <div className="pi-relay-empty-keys">
                  <div className="pi-relay-empty-icon" aria-hidden="true">
                    <KeyRound size={20} />
                  </div>
                  <p>
                    尚未配置 {meta.name} 自定义中转站，当前默认使用「官方账号」。你可以添加中转站并在官方与中转之间随时切换。
                  </p>
                  <div className="cli-relay-head-actions">
                    <button type="button" className="button-secondary pi-relay-compact-btn" onClick={addMicuPreset}>
                      <img className="relay-brand-logo" src="./micu-logo.png" alt="" style={{ width: 14, height: 14 }} />
                      添加米醋预设
                    </button>
                    <button type="button" className="button-secondary pi-relay-compact-btn" onClick={addBlankRelay}>
                      <Plus size={14} /> 自定义添加
                    </button>
                  </div>
                </div>
              ) : (
                <div className="pi-relay-keys-list">
                  {draft.relays.map((relay) => {
                    const isEnabled = relay.enabled !== false
                    const isActive = isEnabled && draft.activeProfileId === relay.id
                    const isOnlyEnabledSource =
                      isEnabled && !draft.officialEnabled && enabledRelays.length <= 1
                    const showSecret = !!visibleSecrets[relay.id]
                    const isFetching = fetchingRelayId === relay.id
                    const modelsText = modelsTextMap[relay.id] ?? relay.models.join('\n')
                    const hasV1Suffix = /\/v1\/?$/i.test(relay.baseUrl.trim())
                    return (
                      <section
                        className={`pi-relay-key-card cli-profile-card ${isActive ? 'is-selected' : ''} ${!isEnabled ? 'is-disabled-official' : ''}`}
                        key={relay.id}
                      >
                        <div className="pi-relay-key-head">
                          <div className="pi-relay-key-badge">
                            <RelayBrandIcon
                              id={relay.id}
                              name={relay.name}
                              baseUrl={relay.baseUrl}
                              size={15}
                              fallback={<KeyRound size={13} />}
                            />
                            <span>{relay.name.trim() || '未命名中转站'}</span>
                            <span className="cli-source-pill is-relay">中转站</span>
                            {relay.hasSecret && <span className="pi-relay-secret-saved-tag">已保存密钥</span>}
                            {!isEnabled ? (
                              <span className="pi-relay-key-label-tag">未启用</span>
                            ) : isActive ? (
                              <span className="pi-relay-secret-saved-tag">当前默认</span>
                            ) : null}
                          </div>
                          <div className="cli-relay-card-actions">
                            <Tooltip content={
                                isOnlyEnabledSource
                                  ? '至少需保持官方账号或一个中转站处于启用状态'
                                  : isEnabled
                                    ? '停用后将在模型列表中隐藏此中转站，配置与密钥保留'
                                    : '启用后将在模型列表中显示此中转站'
                              }><label
                              className={`cli-official-switch ${isOnlyEnabledSource ? 'is-locked' : ''}`}

                            >
                              <input
                                type="checkbox"
                                checked={isEnabled}
                                disabled={saving || isOnlyEnabledSource}
                                onChange={(e) => handleToggleRelayEnabled(relay.id, e.target.checked)}
                              />
                              <span>启用</span>
                            </label></Tooltip>
                            <button
                              type="button"
                              className={
                                isActive
                                  ? 'button-secondary pi-relay-compact-btn is-active-switch'
                                  : 'button-secondary pi-relay-compact-btn'
                              }
                              disabled={!isEnabled || isActive || saving}
                              onClick={() => handleSelectActiveProfile(relay.id)}
                            >
                              {isActive ? (
                                <>
                                  <Check size={13} /> 当前默认
                                </>
                              ) : (
                                '切换为默认'
                              )}
                            </button>
                            <Tooltip content="删除此中转站（不影响官方账号）"><button
                              type="button"
                              className="remote-host-icon-btn is-danger"
                              aria-label="删除中转站"
                              onClick={() => removeRelay(relay.id)}
                            >
                              <Trash2 size={14} />
                            </button></Tooltip>
                          </div>
                        </div>

                        <div className="pi-relay-grid-2">
                          <div>
                            <label className="field-label">中转站名称</label>
                            <input
                              className="field-input"
                              value={relay.name}
                              placeholder="例如：米醋"
                              onChange={(e) => updateRelay(relay.id, { name: e.target.value })}
                            />
                          </div>
                          <div>
                            <label className="field-label">Base URL</label>
                            <input
                              type="url"
                              className="field-input mono-input"
                              value={relay.baseUrl}
                              placeholder={meta.urlPlaceholder}
                              onChange={(e) => updateRelay(relay.id, { baseUrl: e.target.value })}
                            />
                            {hasV1Suffix && engine !== 'codex' && (
                              <span className="cli-field-hint is-warn">
                                提示：{meta.name} 中转地址通常不带 <code>/v1</code>（如 <code>https://www.micuapi.ai</code>）。
                              </span>
                            )}
                          </div>
                        </div>

                        <div className={engine === 'claude-code' ? 'pi-relay-grid-2' : ''}>
                          <div>
                            <label className="field-label">API Key</label>
                            <div className="password-wrap">
                              <input
                                type={showSecret ? 'text' : 'password'}
                                autoComplete="off"
                                className="field-input mono-input"
                                value={relay.secret}
                                placeholder={relay.hasSecret ? '已加密保存原密钥，留空则继续保留' : '请输入 API Key (sk-...)'}
                                onChange={(e) => updateRelay(relay.id, { secret: e.target.value })}
                              />
                              <button
                                type="button"
                                className="password-eye"
                                aria-label={showSecret ? '隐藏密钥' : '显示密钥'}
                                onClick={() => setVisibleSecrets((prev) => ({ ...prev, [relay.id]: !prev[relay.id] }))}
                              >
                                {showSecret ? <EyeOff size={15} /> : <Eye size={15} />}
                              </button>
                            </div>
                          </div>

                          {engine === 'claude-code' && (
                            <div>
                              <label className="field-label">鉴权方式</label>
                              <select
                                className="field-input pi-relay-select"
                                value={relay.authHeaderMode ?? 'api-key'}
                                onChange={(e) =>
                                  updateRelay(relay.id, {
                                    authHeaderMode: e.target.value as ClaudeAuthHeaderMode,
                                  })
                                }
                              >
                                <option value="api-key">ANTHROPIC_API_KEY（推荐 · 米醋默认）</option>
                                <option value="auth-token">ANTHROPIC_AUTH_TOKEN（Bearer Token）</option>
                              </select>
                            </div>
                          )}
                        </div>

                        {engine === 'claude-code' && (
                          <div className="cli-claude-aliases">
                            <span className="field-label">默认模型别名映射（可选，适用于非标准 Claude 分组如 vip_2_cc）</span>
                            <div className="cli-alias-grid-3">
                              <input
                                className="field-input mono-input"
                                placeholder="Sonnet 默认映射（可留空）"
                                value={relay.defaultSonnetModel ?? ''}
                                onChange={(e) => updateRelay(relay.id, { defaultSonnetModel: e.target.value })}
                              />
                              <input
                                className="field-input mono-input"
                                placeholder="Opus 默认映射（可留空）"
                                value={relay.defaultOpusModel ?? ''}
                                onChange={(e) => updateRelay(relay.id, { defaultOpusModel: e.target.value })}
                              />
                              <input
                                className="field-input mono-input"
                                placeholder="Haiku 默认映射（可留空）"
                                value={relay.defaultHaikuModel ?? ''}
                                onChange={(e) => updateRelay(relay.id, { defaultHaikuModel: e.target.value })}
                              />
                            </div>
                          </div>
                        )}

                        <div className="cli-models-editor">
                          <div className="pi-relay-models-bar">
                            <span className="pi-relay-models-title">
                              可用模型列表（{relay.models.length} 个）
                            </span>
                            {(engine === 'gemini' || engine === 'agy') && (
                              <Tooltip content="向 Base URL 的 /v1beta/models 拉取可用模型"><button
                                type="button"
                                className="button-secondary pi-relay-lookup-btn"
                                disabled={!relay.baseUrl.trim() || isFetching || isRemoteDisconnected}
                                onClick={() => void handleFetchGeminiModels(relay)}
                              >
                                {isFetching ? <Loader2 size={12} className="spin" /> : <Download size={12} />}
                                {isFetching ? '拉取中…' : '拉取 /v1beta/models'}
                              </button></Tooltip>
                            )}
                          </div>
                          <textarea
                            className="field-textarea cli-models-textarea mono-input"
                            rows={engine === 'agy' ? 4 : 3}
                            placeholder={meta.modelsPlaceholder}
                            value={modelsText}
                            onChange={(e) => {
                              const nextText = e.target.value
                              setModelsTextMap((prev) => ({ ...prev, [relay.id]: nextText }))
                              updateRelay(relay.id, { models: parseModelsText(nextText) })
                            }}
                          />
                        </div>
                      </section>
                    )
                  })}
                </div>
              )}
            </section>
          </div>
        )}
      </div>

      <div className="pi-relay-footer">
        <div className="pi-relay-footer-status" role="status">
          {notice ? (
            <span className={`pi-relay-status-msg is-${notice.tone}`}>
              {notice.tone === 'success' ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
              <span>{notice.text}</span>
            </span>
          ) : validationError ? (
            <span className="pi-relay-status-msg is-warning">
              <AlertTriangle size={14} />
              <span>待完善：{validationError}</span>
            </span>
          ) : (
            <span className="pi-relay-status-msg is-muted">
              <span>
                当前默认：{activeName} · 密钥仅加密保存在 Bot Chat 本地目录，不改写宿主机官方配置
              </span>
            </span>
          )}
        </div>

        <div className="pi-relay-footer-actions">
          <button
            type="button"
            className="button-primary"
            disabled={!host || loading || saving || Boolean(validationError) || !isDirty}
            onClick={() => void saveDraft(draft)}
          >
            {saving ? (
              <>
                <Loader2 size={14} className="spin" /> 正在保存…
              </>
            ) : (
              <>
                <Check size={14} /> 保存并生效
              </>
            )}
          </button>
        </div>
      </div>
    </>
  )
}

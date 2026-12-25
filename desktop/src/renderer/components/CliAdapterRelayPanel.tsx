import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Check, CheckCircle2, KeyRound, Loader2, Plus, ShieldCheck } from 'lucide-react'
import {
  OFFICIAL_PROFILE_ID,
  type CliAdapterRelayConfig,
  type CliAdapterRelayDraft,
  type CliRelayEngine,
  type CliRelayProfileDraft,
} from '@shared/cli-relay'
import type { HostConfig } from '@shared/types'
import { CliRelayProfileCard } from './CliRelayProfileCard'
import {
  CLI_RELAY_ENGINE_META,
  createEmptyCliRelay,
  makeCliRelayId,
  toCliRelayDraft,
  validateCliRelayDraft,
} from './cliRelayMeta'
import { Tooltip } from './Tooltip'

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
  const meta = CLI_RELAY_ENGINE_META[engine]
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
  const [lookingUpModel, setLookingUpModel] = useState<Record<string, boolean>>({})
  const [refreshingModelsDev, setRefreshingModelsDev] = useState(false)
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
        const nextDraft = toCliRelayDraft(cfg)
        setDraft(nextDraft)
        setSavedSnapshot(JSON.stringify(nextDraft))
        setDiagnostics(cfg.diagnostics)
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
  const validationError = useMemo(() => validateCliRelayDraft(draft), [draft])

  function updateRelay(id: string, patch: Partial<CliRelayProfileDraft>) {
    setDraft((prev) => ({
      ...prev,
      relays: prev.relays.map((r) => (r.id === id ? { ...r, ...patch } : r)),
    }))
  }

  function addBlankRelay() {
    const next = createEmptyCliRelay(engine, draft.relays.length)
    setDraft((prev) => ({ ...prev, relays: [...prev.relays, next] }))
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
      id: makeCliRelayId('micu'),
      name,
      baseUrl: preset.baseUrl,
      enabled: true,
      secret: '',
      hasSecret: false,
      models: [...preset.models],
      ...(preset.authHeaderMode ? { authHeaderMode: preset.authHeaderMode } : {}),
    }
    setDraft((prev) => ({ ...prev, relays: [...prev.relays, next] }))
    setNotice(
      engine === 'codex'
        ? {
            tone: 'warning',
            text: `已添加「${name}」预设。请先确认米醋的 Codex Responses API 地址及可用模型 ID，再填入 API Key 和模型后保存；预设地址尚未验证连通性。`,
          }
        : { tone: 'success', text: `已添加「${name}」预设，请填入 API Key 后保存生效。` },
    )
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
  }

  async function saveDraft(nextDraft: CliAdapterRelayDraft, successMessage?: string) {
    if (!host) return
    setSaving(true)
    setNotice(null)
    try {
      const saved = await window.desktopApi.cliRelay.save(host.id, engine, nextDraft)
      const normalized = toCliRelayDraft(saved)
      setDraft(normalized)
      setSavedSnapshot(JSON.stringify(normalized))
      setDiagnostics(saved.diagnostics)
      setVisibleSecrets({})
      const activeName =
        normalized.activeProfileId === OFFICIAL_PROFILE_ID
          ? '官方账号'
          : (normalized.relays.find((r) => r.id === normalized.activeProfileId)?.name ?? '官方账号')
      setNotice({
        tone: 'success',
        text:
          successMessage ??
          `已保存并生效：${host.name} · ${meta.name} 当前默认使用「${activeName}」（官方账号已保留）。`,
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

  async function handleRefreshModelsDev() {
    if (refreshingModelsDev) return
    setRefreshingModelsDev(true)
    setNotice(null)
    try {
      const res = await window.desktopApi.piRelay.refreshModelsDev()
      setNotice({
        tone: 'success',
        text: `已从 models.dev 强制刷新本地模型库缓存（共 ${res.count} 个模型）。`,
      })
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      setRefreshingModelsDev(false)
    }
  }

  async function handleLookupModel(
    token: string,
    modelId: string,
  ): Promise<{ name?: string; contextWindow?: string } | null> {
    const trimmed = modelId.trim()
    if (!trimmed) {
      setNotice({ tone: 'warning', text: '请先输入模型 ID，再点击「填入信息」。' })
      return null
    }
    setLookingUpModel((prev) => ({ ...prev, [token]: true }))
    setNotice(null)
    try {
      const info = await window.desktopApi.piRelay.lookupModel(trimmed)
      if (!info) {
        setNotice({ tone: 'warning', text: `models.dev 未找到与「${trimmed}」匹配的模型，请手动填写参数。` })
        return null
      }
      setNotice({
        tone: 'success',
        text: `已从 models.dev 填入「${info.name}」（上下文 ${info.contextWindow || '自动识别'}）`,
      })
      return {
        name: info.name,
        contextWindow: info.contextWindow || '',
      }
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : String(err) })
      return null
    } finally {
      setLookingUpModel((prev) => ({ ...prev, [token]: false }))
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
                  <Tooltip
                    content={
                      enabledRelays.length === 0 && draft.officialEnabled
                        ? '请先启用至少一个中转站后再停用官方账号'
                        : draft.officialEnabled
                          ? '关闭后将在模型列表中隐藏官方模型，宿主机官方登录态仍保留'
                          : '开启后将在模型列表中显示官方模型'
                    }
                  >
                    <label
                      className={`cli-official-switch ${enabledRelays.length === 0 && draft.officialEnabled ? 'is-locked' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={draft.officialEnabled}
                        disabled={saving || (enabledRelays.length === 0 && draft.officialEnabled)}
                        onChange={(e) => handleToggleOfficialEnabled(e.target.checked)}
                      />
                      <span>启用官方</span>
                    </label>
                  </Tooltip>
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
                  <button type="button" className="button-secondary pi-relay-compact-btn" onClick={addMicuPreset}>
                    <img className="relay-brand-logo" src="./micu-logo.png" alt="" style={{ width: 14, height: 14 }} />
                    添加米醋预设
                  </button>
                  <button type="button" className="button-secondary pi-relay-compact-btn" onClick={addBlankRelay}>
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
                    const isOnlyEnabledSource = isEnabled && !draft.officialEnabled && enabledRelays.length <= 1
                    return (
                      <CliRelayProfileCard
                        key={relay.id}
                        engine={engine}
                        meta={meta}
                        relay={relay}
                        isEnabled={isEnabled}
                        isActive={isActive}
                        isOnlyEnabledSource={isOnlyEnabledSource}
                        showSecret={!!visibleSecrets[relay.id]}
                        isFetching={fetchingRelayId === relay.id}
                        saving={saving}
                        isRemoteDisconnected={isRemoteDisconnected}
                        lookingUpModel={lookingUpModel}
                        refreshingModelsDev={refreshingModelsDev}
                        onToggleEnabled={(nextEnabled) => handleToggleRelayEnabled(relay.id, nextEnabled)}
                        onSelectActive={() => handleSelectActiveProfile(relay.id)}
                        onRemove={() => removeRelay(relay.id)}
                        onUpdate={(patch) => updateRelay(relay.id, patch)}
                        onToggleShowSecret={() =>
                          setVisibleSecrets((prev) => ({ ...prev, [relay.id]: !prev[relay.id] }))
                        }
                        onFetchGeminiModels={() => void handleFetchGeminiModels(relay)}
                        onRefreshModelsDev={() => void handleRefreshModelsDev()}
                        onLookupModel={handleLookupModel}
                        onChangeModels={(nextModels, nextModelMeta) =>
                          updateRelay(relay.id, { models: nextModels, modelMeta: nextModelMeta })
                        }
                      />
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

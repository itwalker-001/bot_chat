import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  KeyRound,
  Laptop,
  Loader2,
  Plus,
  Server,
  ShieldAlert,
} from 'lucide-react'
import type { EngineId, HostConfig } from '../../shared/types'
import type { PiExistingProvider, PiRelayDraft, PiRelayEntryDraft, PiRelayModel } from '../../shared/ipc'
import type { CliRelayEngine } from '../../shared/cli-relay'
import {
  applyPiMicuPreset,
  createBlankPiRelay,
  createEmptyPiModel,
  needsAnthropicAdaptiveThinking,
  type PiRelayConfigSource,
} from '../../shared/pi-relay-preset'
import { CliAdapterRelayPanel } from './CliAdapterRelayPanel'
import { EngineIcon } from './ModelFields'
import { PiRelayCard } from './PiRelayCard'
import {
  PiRelayExistingProviders,
  PiRelayReviewPane,
  validatePiRelayDraft,
} from './PiRelayReviewAndProviders'

type AdapterTabId = 'pi' | CliRelayEngine

const ADAPTER_TABS: { id: AdapterTabId; label: string }[] = [
  { id: 'pi', label: 'Pi' },
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'gemini', label: 'Gemini CLI' },
  { id: 'agy', label: 'Antigravity' },
  { id: 'codex', label: 'Codex' },
]

const emptyDraft = (): PiRelayDraft => ({ relays: [], removedProviderIds: [] })

export function PiRelaySettings({
  hosts,
  open,
  onModelsChanged,
}: {
  hosts: HostConfig[]
  open: boolean
  onModelsChanged?: (engine: EngineId) => void
}) {
  const [hostId, setHostId] = useState('local')
  const [activeAdapter, setActiveAdapter] = useState<AdapterTabId>('pi')
  const [draft, setDraft] = useState<PiRelayDraft>(emptyDraft)
  const [newRelayId, setNewRelayId] = useState<string | null>(null)
  const [configSource, setConfigSource] = useState<PiRelayConfigSource>('empty')
  const [otherProviders, setOtherProviders] = useState<PiExistingProvider[]>([])
  const [pendingRemovedProviders, setPendingRemovedProviders] = useState<PiExistingProvider[]>([])
  const [phase, setPhase] = useState<'edit' | 'review'>('edit')
  const [confirmed, setConfirmed] = useState(false)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'warning'; text: string } | null>(null)
  const [visibleSecrets, setVisibleSecrets] = useState<Record<string, boolean>>({})
  const [lookingUpModel, setLookingUpModel] = useState<Record<string, boolean>>({})
  const [refreshingModelsDev, setRefreshingModelsDev] = useState(false)
  const host = hosts.find((h) => h.id === hostId) ?? hosts[0]
  const isRemoteDisconnected = !!host && host.kind === 'remote' && host.status !== 'connected'

  useEffect(() => {
    if (!open || !host || activeAdapter !== 'pi') return
    let cancelled = false
    setPhase('edit')
    setConfirmed(false)
    setNotice(null)
    setPendingRemovedProviders([])
    setVisibleSecrets({})
    if (host.kind === 'remote' && host.status !== 'connected') {
      setLoading(false)
      setDraft(emptyDraft())
      setConfigSource('empty')
      setOtherProviders([])
      return
    }
    setLoading(true)
    window.desktopApi.piRelay
      .get(host.id)
      .then((config) => {
        if (cancelled) return
        if (config) {
          setDraft({
            relays: config.relays.map((relay) => ({
              id: relay.id,
              name: relay.name,
              baseUrl: relay.baseUrl,
              api: relay.api,
              keys: relay.keys.map((k) => ({
                id: k.id,
                providerId: k.providerId,
                label: k.label,
                secret: '',
                hasSecret: k.hasSecret,
                models: k.models,
              })),
            })),
            removedProviderIds: [],
          })
          setConfigSource(config.source ?? 'empty')
          setOtherProviders(config.existingProviders ?? [])
        } else {
          setDraft(emptyDraft())
          setConfigSource('empty')
          setOtherProviders([])
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setDraft(emptyDraft())
          setConfigSource('empty')
          setOtherProviders([])
          setNotice({ tone: 'error', text: String(err) })
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [host?.id, host?.status, open, activeAdapter])

  useEffect(() => {
    if (!newRelayId) return
    const field = document.getElementById(`pi-relay-name-${newRelayId}`)
    field?.focus()
    setNewRelayId(null)
  }, [newRelayId])

  function updateRelay(relayId: string, patch: Partial<PiRelayEntryDraft>) {
    setDraft((d) => ({ ...d, relays: d.relays.map((r) => (r.id === relayId ? { ...r, ...patch } : r)) }))
  }

  function addRelay() {
    const id = crypto.randomUUID()
    setDraft((d) => ({
      ...d,
      relays: [
        ...d.relays,
        createBlankPiRelay(() => id, d.relays.length === 0 ? 'Pi 中转站' : `中转站 ${d.relays.length + 1}`),
      ],
    }))
    setNotice(null)
    setNewRelayId(id)
  }

  function removeRelay(relay: PiRelayEntryDraft) {
    const providerIds = relay.keys.map((k) => k.providerId?.trim()).filter((id): id is string => Boolean(id))
    setDraft((d) => ({
      ...d,
      relays: d.relays.filter((r) => r.id !== relay.id),
      removedProviderIds: Array.from(new Set([...(d.removedProviderIds ?? []), ...providerIds])),
    }))
    setVisibleSecrets((prev) => {
      const next = { ...prev }
      for (const key of relay.keys) delete next[key.id]
      return next
    })
  }

  function updateKey(relayId: string, keyId: string, patch: Partial<PiRelayEntryDraft['keys'][number]>) {
    setDraft((d) => ({
      ...d,
      relays: d.relays.map((r) =>
        r.id === relayId ? { ...r, keys: r.keys.map((k) => (k.id === keyId ? { ...k, ...patch } : k)) } : r,
      ),
    }))
  }

  function updateModel(relayId: string, keyId: string, index: number, patch: Partial<PiRelayModel>) {
    setDraft((d) => ({
      ...d,
      relays: d.relays.map((r) =>
        r.id === relayId
          ? {
              ...r,
              keys: r.keys.map((k) =>
                k.id === keyId
                  ? { ...k, models: k.models.map((item, idx) => (idx === index ? { ...item, ...patch } : item)) }
                  : k,
              ),
            }
          : r,
      ),
    }))
  }

  function addKey(relayId: string) {
    setDraft((d) => ({
      ...d,
      relays: d.relays.map((r) =>
        r.id === relayId
          ? {
              ...r,
              keys: [
                ...r.keys,
                {
                  id: crypto.randomUUID(),
                  label: r.keys.length ? `${r.name.trim() || 'Key'} ${r.keys.length + 1}` : r.name.trim() || 'Key 1',
                  secret: '',
                  hasSecret: false,
                  models: [createEmptyPiModel()],
                },
              ],
            }
          : r,
      ),
    }))
  }

  function removeKey(relayId: string, key: PiRelayEntryDraft['keys'][number]) {
    setDraft((d) => ({
      ...d,
      relays: d.relays.map((r) => (r.id === relayId ? { ...r, keys: r.keys.filter((k) => k.id !== key.id) } : r)),
      removedProviderIds: key.providerId
        ? Array.from(new Set([...(d.removedProviderIds ?? []), key.providerId]))
        : d.removedProviderIds,
    }))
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

  async function handleLookupModel(relayId: string, keyId: string, index: number, modelId: string) {
    const trimmed = modelId.trim()
    if (!trimmed) {
      setNotice({ tone: 'warning', text: '请先输入模型 ID，再点击「填入模型信息」。' })
      return
    }
    const token = `${relayId}:${keyId}:${index}`
    setLookingUpModel((prev) => ({ ...prev, [token]: true }))
    setNotice(null)
    try {
      const info = await window.desktopApi.piRelay.lookupModel(trimmed)
      if (!info) {
        setNotice({ tone: 'warning', text: `models.dev 未找到与「${trimmed}」匹配的模型，请手动填写参数。` })
        return
      }
      const currentRelay = draft.relays.find((r) => r.id === relayId)
      const currentModel = currentRelay?.keys.find((k) => k.id === keyId)?.models[index]
      const effectiveApi = currentModel?.api || currentRelay?.api
      const shouldEnableAdaptive =
        effectiveApi === 'anthropic-messages' &&
        (needsAnthropicAdaptiveThinking(trimmed) || needsAnthropicAdaptiveThinking(info.matchedId))
      updateModel(relayId, keyId, index, {
        name: info.name,
        contextWindow: info.contextWindow || '',
        maxTokens: info.maxTokens || '',
        reasoning: info.reasoning,
        imageInput: info.imageInput,
        ...(shouldEnableAdaptive ? { forceAdaptiveThinking: true } : {}),
      })
      const isAnthropicModel =
        info.providerKey === 'anthropic' || info.provider.trim().toLowerCase() === 'anthropic'
      const protocolHint =
        isAnthropicModel && effectiveApi === 'openai-completions'
          ? '；原厂为 Anthropic，若中转站需原生协议，可在模型下方将「API 协议」切换为 Anthropic Messages'
          : ''
      const caps = [info.reasoning ? '推理/思考' : '', info.imageInput ? '图片输入' : ''].filter(Boolean).join(' · ')
      setNotice({
        tone: 'success',
        text: `已从 models.dev 填入「${info.name}」（上下文 ${info.contextWindow || '默认'} · 最大输出 ${info.maxTokens || '默认'}${caps ? ` · ${caps}` : ''}）${protocolHint}`,
      })
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      setLookingUpModel((prev) => ({ ...prev, [token]: false }))
    }
  }

  function handleApplyMicuPreset() {
    const next = applyPiMicuPreset({ draft, createId: () => crypto.randomUUID() })
    setDraft(next.draft)
    setNotice(next.notice)
  }

  function removeOtherProvider(provider: PiExistingProvider) {
    setOtherProviders((providers) => providers.filter((p) => p.providerId !== provider.providerId))
    setPendingRemovedProviders((providers) => [...providers, provider])
    setDraft((d) => ({
      ...d,
      removedProviderIds: Array.from(new Set([...(d.removedProviderIds ?? []), provider.providerId])),
    }))
  }

  function restoreOtherProvider(provider: PiExistingProvider) {
    setPendingRemovedProviders((providers) => providers.filter((p) => p.providerId !== provider.providerId))
    setOtherProviders((providers) => [...providers, provider])
    setDraft((d) => ({
      ...d,
      removedProviderIds: (d.removedProviderIds ?? []).filter((id) => id !== provider.providerId),
    }))
  }

  const error = validatePiRelayDraft(draft)
  const totalKeys = draft.relays.reduce((n, r) => n + r.keys.length, 0)
  const totalModels = draft.relays.reduce((n, r) => n + r.keys.reduce((m, k) => m + k.models.length, 0), 0)
  const canProceedReview = !error && !!host && !isRemoteDisconnected && !loading

  async function handleApply() {
    if (!host) return
    setSaving(true)
    try {
      const result = await window.desktopApi.piRelay.apply(host.id, draft, true)
      setNotice({
        tone: 'success',
        text: `已应用到 ${host.name}，并已重置该主机现有的 Pi 进程以加载新配置。${result.backupPath ? `原配置已备份至：${result.backupPath}` : '原配置为空，无需备份。'}`,
      })
      setDraft((d) => ({
        ...d,
        relays: d.relays.map((relay) => ({
          ...relay,
          keys: relay.keys.map((k) => ({ ...k, providerId: k.providerId ?? `botchat-${k.id}`, secret: '', hasSecret: true })),
        })),
        removedProviderIds: [],
      }))
      setVisibleSecrets({})
      setPendingRemovedProviders([])
      setConfigSource(draft.relays.length > 0 ? 'botchat' : 'empty')
      setPhase('edit')
      onModelsChanged?.('pi')
    } catch (err) {
      setNotice({ tone: 'error', text: `应用失败：${String(err)}` })
    } finally {
      setSaving(false)
      setConfirmed(false)
    }
  }

  return (
    <div className="pi-relay-settings">
      <aside className="pi-relay-hosts" aria-label="目标主机列表">
        <div className="pi-relay-hosts-label">目标主机</div>
        <div className="pi-relay-host-list">
          {hosts.map((h) => {
            const isSelected = h.id === host?.id
            const statusClass =
              h.kind === 'local' || h.status === 'connected'
                ? 'is-connected'
                : h.status === 'connecting'
                  ? 'is-connecting'
                  : 'is-disconnected'
            const statusText =
              h.kind === 'local'
                ? '本机'
                : h.status === 'connected'
                  ? 'SSH · 已连接'
                  : h.status === 'connecting'
                    ? 'SSH · 连接中…'
                    : 'SSH · 未连接'
            return (
              <button
                key={h.id}
                type="button"
                className={`pi-relay-host-item ${isSelected ? 'selected' : ''}`}
                disabled={saving}
                onClick={() => setHostId(h.id)}
              >
                <span className={`pi-relay-host-icon ${statusClass}`} aria-hidden="true">
                  {h.kind === 'local' ? <Laptop size={15} /> : <Server size={15} />}
                </span>
                <span className="pi-relay-host-meta">
                  <span className="pi-relay-host-name">{h.name}</span>
                  <span className="pi-relay-host-status">
                    <span className={`pi-relay-host-dot ${statusClass}`} aria-hidden="true" />
                    {statusText}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
      </aside>

      <div className="pi-relay-main">
        <div className="pi-relay-adapter-bar">
          <div className="pi-relay-adapter-tabs" role="tablist" aria-label="适配器配置">
            {ADAPTER_TABS.map((tab) => {
              const active = activeAdapter === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  disabled={saving}
                  className={`pi-relay-adapter-pill ${active ? 'is-active' : 'is-clickable'}`}
                  onClick={() => setActiveAdapter(tab.id)}
                >
                  <span className="pi-relay-adapter-pill-icon" aria-hidden="true">
                    <EngineIcon engine={tab.id} />
                  </span>
                  <span>{tab.label}</span>
                </button>
              )
            })}
          </div>
          {host && (
            <span className="pi-relay-target-badge">
              {host.kind === 'local' ? <Laptop size={12} /> : <Server size={12} />}
              {host.name}
            </span>
          )}
        </div>

        {activeAdapter !== 'pi' ? (
          <CliAdapterRelayPanel
            host={host}
            engine={activeAdapter}
            open={open}
            onSaved={(eng) => onModelsChanged?.(eng)}
          />
        ) : (
          <>
            <div className="pi-relay-scroll">
              {loading ? (
                <div className="pi-relay-loading">
                  <Loader2 size={18} className="spin" />
                  <span>正在读取 {host?.name ?? '目标主机'} 的 Pi 配置…</span>
                </div>
              ) : phase === 'edit' ? (
                <div className="pi-relay-form">
                  {isRemoteDisconnected && (
                    <div className="pi-relay-banner is-warning">
                      <AlertTriangle size={14} />
                      <span>当前远程主机尚未连接，请先在左侧栏「远程主机」中连接后再读取并应用配置。</span>
                    </div>
                  )}

                  {configSource === 'existing' && (
                    <div className="pi-relay-banner is-success">
                      <CheckCircle2 size={14} />
                      <span>
                        已自动加载当前主机 <code>~/.pi/agent/models.json</code> 中的原有配置；修改并应用后将原地更新，并保留原有扩展字段与未修改密钥。
                      </span>
                    </div>
                  )}

                  <div className="pi-relay-banner is-info">
                    <ShieldAlert size={14} />
                    <span>
                      配置将写入目标主机的 <code>~/.pi/agent/models.json</code>。密钥在 Pi 配置中以明文保存，请仅用于可信主机。
                    </span>
                  </div>

                  <section className="pi-relay-section">
                    <div className="pi-relay-section-head">
                      <div className="pi-relay-section-title">
                        <h4>中转站</h4>
                        <span className="pi-relay-count-pill">
                          {draft.relays.length} 个中转站 · {totalKeys} 把 Key · {totalModels} 个模型
                        </span>
                      </div>
                      <div className="cli-relay-head-actions">
                        <button
                          type="button"
                          className="button-secondary pi-relay-compact-btn"
                          onClick={handleApplyMicuPreset}
                        >
                          <img className="relay-brand-logo" src="./micu-logo.png" alt="" style={{ width: 14, height: 14 }} />
                          添加米醋预设
                        </button>
                        <button type="button" className="button-secondary pi-relay-compact-btn" onClick={addRelay}>
                          <Plus size={14} /> 添加中转站
                        </button>
                      </div>
                    </div>

                    {draft.relays.length === 0 ? (
                      <div className="pi-relay-empty-keys">
                        <div className="pi-relay-empty-icon" aria-hidden="true">
                          <KeyRound size={20} />
                        </div>
                        <p>尚未配置 Pi 中转站，请先添加一个中转站并填写 Base URL、API Key 与模型。</p>
                      </div>
                    ) : (
                      <div className="pi-relay-relays-list">
                        {draft.relays.map((relay, relayIndex) => (
                          <PiRelayCard
                            key={relay.id}
                            relay={relay}
                            relayIndex={relayIndex}
                            visibleSecrets={visibleSecrets}
                            lookingUpModel={lookingUpModel}
                            refreshingModelsDev={refreshingModelsDev}
                            onRefreshModelsDev={() => void handleRefreshModelsDev()}
                            onToggleSecret={(keyId) =>
                              setVisibleSecrets((prev) => ({ ...prev, [keyId]: !prev[keyId] }))
                            }
                            onUpdateRelay={updateRelay}
                            onRemoveRelay={removeRelay}
                            onAddKey={addKey}
                            onUpdateKey={updateKey}
                            onRemoveKey={removeKey}
                            onUpdateModel={updateModel}
                            onLookupModel={(rid, kid, idx, mid) => void handleLookupModel(rid, kid, idx, mid)}
                          />
                        ))}
                      </div>
                    )}
                  </section>

                  <PiRelayExistingProviders
                    otherProviders={otherProviders}
                    pendingRemovedProviders={pendingRemovedProviders}
                    onRemoveProvider={removeOtherProvider}
                    onRestoreProvider={restoreOtherProvider}
                  />
                </div>
              ) : (
                <PiRelayReviewPane
                  host={host}
                  draft={draft}
                  totalKeys={totalKeys}
                  totalModels={totalModels}
                  confirmed={confirmed}
                  onConfirmedChange={setConfirmed}
                />
              )}
            </div>

            <div className="pi-relay-footer">
              <div className="pi-relay-footer-status" role="status">
                {notice ? (
                  <span className={`pi-relay-status-msg is-${notice.tone}`}>
                    {notice.tone === 'success' ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
                    <span>{notice.text}</span>
                  </span>
                ) : phase === 'edit' && error ? (
                  <span className="pi-relay-status-msg is-warning">
                    <AlertTriangle size={14} />
                    <span>待完善：{error}</span>
                  </span>
                ) : (
                  <span className="pi-relay-status-msg is-muted">
                    <span>修改仅在确认应用后写入目标主机</span>
                  </span>
                )}
              </div>

              <div className="pi-relay-footer-actions">
                {phase === 'edit' ? (
                  <button
                    type="button"
                    className="button-primary"
                    disabled={!canProceedReview}
                    onClick={() => {
                      setPhase('review')
                      setNotice(null)
                    }}
                  >
                    预览并应用
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="button-secondary"
                      disabled={saving}
                      onClick={() => {
                        setPhase('edit')
                        setConfirmed(false)
                      }}
                    >
                      返回编辑
                    </button>
                    <button
                      type="button"
                      className="button-primary"
                      disabled={!confirmed || saving}
                      onClick={() => void handleApply()}
                    >
                      {saving ? (
                        <>
                          <Loader2 size={14} className="spin" /> 正在应用…
                        </>
                      ) : (
                        <>
                          <Check size={14} /> 确认应用
                        </>
                      )}
                    </button>
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

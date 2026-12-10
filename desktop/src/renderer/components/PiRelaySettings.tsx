import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  Brain,
  Check,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  Image as ImageIcon,
  KeyRound,
  Laptop,
  Loader2,
  Plus,
  Server,
  ShieldAlert,
  Trash2,
  Wand2,
} from 'lucide-react'
import type { EngineId, HostConfig } from '../../shared/types'
import type { PiExistingProvider, PiRelayDraft, PiRelayEntryDraft, PiRelayModel } from '../../shared/ipc'
import type { CliRelayEngine } from '../../shared/cli-relay'
import {
  applyPiMicuPreset,
  createBlankPiRelay,
  createEmptyPiModel,
  type PiRelayConfigSource,
} from '../../shared/pi-relay-preset'
import { CliAdapterRelayPanel } from './CliAdapterRelayPanel'
import { EngineIcon, RelayBrandIcon } from './ModelFields'
import { Tooltip } from './Tooltip'

type AdapterTabId = 'pi' | CliRelayEngine

const ADAPTER_TABS: { id: AdapterTabId; label: string }[] = [
  { id: 'pi', label: 'Pi' },
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'gemini', label: 'Gemini CLI' },
  { id: 'agy', label: 'Antigravity' },
  { id: 'codex', label: 'Codex' },
]

const emptyDraft = (): PiRelayDraft => ({ relays: [], removedProviderIds: [] })
const normalizeBaseUrl = (value: string) => value.trim().replace(/\/+$/, '')
const positive = (n: string) => !n || (/^[1-9]\d*$/.test(n) && Number.isSafeInteger(Number(n)))

function relayLabel(relay: PiRelayEntryDraft) {
  return relay.name.trim() || '未命名中转站'
}

function draftError(draft: PiRelayDraft): string {
  if (!draft.relays.length && !draft.removedProviderIds?.length) return '请至少添加一个中转站'
  const identities = new Set<string>()
  for (const relay of draft.relays) {
    const name = relayLabel(relay)
    if (!relay.name.trim()) return '请填写中转站名称'
    if (!/^https?:\/\/[^\s/]+(?:\/[^\s]*)?$/i.test(relay.baseUrl.trim())) return `「${name}」的 Base URL 无效`
    const identity = `${relay.api}|${normalizeBaseUrl(relay.baseUrl)}`
    if (identities.has(identity)) return `「${name}」与另一个中转站的 Base URL 和协议重复`
    identities.add(identity)
    if (!relay.keys.length) return `「${name}」请至少添加一把 Key`
    const labels = relay.keys.map((k) => k.label.trim())
    if (labels.some((l) => !l) || new Set(labels).size !== labels.length) return `「${name}」的 Key 名称不能为空或重复`
    if (relay.keys.some((k) => !k.hasSecret && !k.secret.trim())) return `请为「${name}」中新建的 Key 填写密钥`
    if (
      relay.keys.some(
        (k) =>
          !k.models.length ||
          k.models.some((m) => !m.id.trim()) ||
          new Set(k.models.map((m) => m.id.trim())).size !== k.models.length,
      )
    ) return `「${name}」每把 Key 须配置至少一个模型且 ID 不重复`
    if (
      relay.keys.some((k) =>
        k.models.some(
          (m) =>
            !positive(m.contextWindow) ||
            !positive(m.maxTokens) ||
            (m.contextWindow && m.maxTokens && Number(m.maxTokens) > Number(m.contextWindow)),
        ),
      )
    ) return `「${name}」模型参数须为正整数，且最大输出不得超过上下文窗口`
  }
  return ''
}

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

  function updateRelay(relayId: string, patch: Partial<PiRelayEntryDraft>) {
    setDraft((d) => ({ ...d, relays: d.relays.map((r) => (r.id === relayId ? { ...r, ...patch } : r)) }))
  }

  useEffect(() => {
    if (!newRelayId) return
    const field = document.getElementById(`pi-relay-name-${newRelayId}`)
    field?.focus()
    setNewRelayId(null)
  }, [newRelayId])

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
      updateModel(relayId, keyId, index, {
        name: info.name,
        contextWindow: info.contextWindow || '',
        maxTokens: info.maxTokens || '',
        reasoning: info.reasoning,
        imageInput: info.imageInput,
      })
      const caps = [info.reasoning ? '推理/思考' : '', info.imageInput ? '图片输入' : ''].filter(Boolean).join(' · ')
      setNotice({
        tone: 'success',
        text: `已从 models.dev 填入「${info.name}」（上下文 ${info.contextWindow || '默认'} · 最大输出 ${info.maxTokens || '默认'}${caps ? ` · ${caps}` : ''}）`,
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

  const error = draftError(draft)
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
        text: `已应用到 ${host.name}。${result.backupPath ? `原配置已备份至：${result.backupPath}` : '原配置为空，无需备份。'}`,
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
                      <section className="pi-relay-card" key={relay.id}>
                        <div className="pi-relay-card-head">
                          <div className="pi-relay-section-title">
                            <RelayBrandIcon
                              id={relay.id}
                              name={relay.name || 'Pi 中转站'}
                              baseUrl={relay.baseUrl}
                              size={15}
                              fallback={<Server size={14} />}
                            />
                            <h4>{relayLabel(relay)}</h4>
                            <span className="pi-relay-count-pill">
                              中转站 {relayIndex + 1} · {relay.keys.length} 把 Key
                            </span>
                          </div>
                          <Tooltip content="删除此中转站" description="确认应用后从目标主机移除">
                            <button
                              type="button"
                              className="remote-host-icon-btn is-danger"
                              aria-label={`删除中转站 ${relayLabel(relay)}`}
                              onClick={() => removeRelay(relay)}
                            >
                              <Trash2 size={14} />
                            </button>
                          </Tooltip>
                        </div>

                        <div className="pi-relay-grid-2">
                          <div>
                            <label className="field-label" htmlFor={`pi-relay-name-${relay.id}`}>中转站名称</label>
                            <input
                              id={`pi-relay-name-${relay.id}`}
                              className="field-input"
                              placeholder="例如：Pi 中转站"
                              value={relay.name}
                              onChange={(e) => updateRelay(relay.id, { name: e.target.value })}
                            />
                          </div>
                          <div>
                            <label className="field-label" htmlFor={`pi-relay-api-${relay.id}`}>API 协议</label>
                            <select
                              id={`pi-relay-api-${relay.id}`}
                              className="field-input pi-relay-select"
                              value={relay.api}
                              onChange={(e) => updateRelay(relay.id, { api: e.target.value as PiRelayEntryDraft['api'] })}
                            >
                              <option value="openai-completions">OpenAI Completions</option>
                              <option value="openai-responses">OpenAI Responses</option>
                              <option value="anthropic-messages">Anthropic Messages</option>
                            </select>
                          </div>
                        </div>

                        <div>
                          <label className="field-label" htmlFor={`pi-relay-url-${relay.id}`}>Base URL</label>
                          <input
                            id={`pi-relay-url-${relay.id}`}
                            type="url"
                            className="field-input mono-input"
                            placeholder="https://api.example.com/v1"
                            value={relay.baseUrl}
                            onChange={(e) => updateRelay(relay.id, { baseUrl: e.target.value })}
                          />
                        </div>

                        <div className="pi-relay-section">
                          <div className="pi-relay-section-head">
                            <div className="pi-relay-section-title">
                              <h4>密钥与模型</h4>
                            </div>
                            <button
                              type="button"
                              className="button-secondary pi-relay-compact-btn"
                              onClick={() => addKey(relay.id)}
                            >
                              <Plus size={14} /> 添加 Key
                            </button>
                          </div>

                          {relay.keys.length === 0 ? (
                            <div className="pi-relay-empty-keys pi-relay-empty-inline">
                              <p>该中转站尚未添加 API Key，请先添加一把 Key 并配置可用模型。</p>
                              <button
                                type="button"
                                className="button-secondary pi-relay-compact-btn"
                                onClick={() => addKey(relay.id)}
                              >
                                <Plus size={14} /> 添加第一把 Key
                              </button>
                            </div>
                          ) : (
                            <div className="pi-relay-keys-list">
                              {relay.keys.map((key, i) => {
                                const showSecret = !!visibleSecrets[key.id]
                                return (
                                  <section className="pi-relay-key-card" key={key.id}>
                                    <div className="pi-relay-key-head">
                                      <div className="pi-relay-key-badge">
                                        <RelayBrandIcon
                                          id={key.providerId}
                                          name={key.label || relay.name}
                                          baseUrl={relay.baseUrl}
                                          size={15}
                                          fallback={<KeyRound size={13} />}
                                        />
                                        <span>{key.providerId && key.providerId !== `botchat-${key.id}` ? `原有配置 · ${key.providerId}` : `Key #${i + 1}`}</span>
                                        {key.label.trim() && key.label.trim() !== key.providerId && (
                                          <span className="pi-relay-key-label-tag">{key.label.trim()}</span>
                                        )}
                                        {key.hasSecret && (
                                          <span className="pi-relay-secret-saved-tag">已保存密钥</span>
                                        )}
                                      </div>
                                      <Tooltip content="删除此 Key"><button
                                        type="button"
                                        className="remote-host-icon-btn is-danger"
                                        aria-label="删除 Key"
                                        onClick={() => removeKey(relay.id, key)}
                                      >
                                        <Trash2 size={14} />
                                      </button></Tooltip>
                                    </div>

                                    <div className="pi-relay-grid-2">
                                      <div>
                                        <label className="field-label">Key 名称</label>
                                        <input
                                          className="field-input"
                                          value={key.label}
                                          placeholder={`Key ${i + 1}`}
                                          onChange={(e) => updateKey(relay.id, key.id, { label: e.target.value })}
                                        />
                                      </div>
                                      <div>
                                        <label className="field-label">密钥 (API Key)</label>
                                        <div className="password-wrap">
                                          <input
                                            type={showSecret ? 'text' : 'password'}
                                            autoComplete="off"
                                            className="field-input mono-input"
                                            value={key.secret}
                                            placeholder={key.hasSecret ? '已保存原密钥，留空则继续保留' : '请输入 API Key'}
                                            onChange={(e) => updateKey(relay.id, key.id, { secret: e.target.value })}
                                          />
                                          <button
                                            type="button"
                                            className="password-eye"
                                            aria-label={showSecret ? '隐藏密钥' : '显示密钥'}
                                            onClick={() =>
                                              setVisibleSecrets((prev) => ({ ...prev, [key.id]: !prev[key.id] }))
                                            }
                                          >
                                            {showSecret ? <EyeOff size={15} /> : <Eye size={15} />}
                                          </button>
                                        </div>
                                      </div>
                                    </div>

                                    <div className="pi-relay-models-wrap">
                                      <div className="pi-relay-models-bar">
                                        <span className="pi-relay-models-title">模型列表</span>
                                        <a
                                          className="pi-relay-models-source"
                                          href="https://models.dev"
                                          target="_blank"
                                          rel="noreferrer"
                                        >
                                          来源：models.dev <ExternalLink size={11} />
                                        </a>
                                      </div>
                                      {key.models.map((m, index) => {
                                        const lookupToken = `${relay.id}:${key.id}:${index}`
                                        const isLookingUp = !!lookingUpModel[lookupToken]
                                        return (
                                          <div className="pi-relay-model-item" key={index}>
                                            <div className="pi-relay-model-grid">
                                              <label className="pi-relay-mini-field">
                                                <span>模型 ID</span>
                                                <input
                                                  className="field-input mono-input"
                                                  aria-label="模型 ID"
                                                  value={m.id}
                                                  placeholder="例如 gpt-6-sol"
                                                  onChange={(e) => updateModel(relay.id, key.id, index, { id: e.target.value })}
                                                />
                                              </label>
                                              <label className="pi-relay-mini-field">
                                                <span>显示名</span>
                                                <input
                                                  className="field-input"
                                                  aria-label="显示名"
                                                  value={m.name ?? ''}
                                                  placeholder="可选，默认同 ID"
                                                  onChange={(e) => updateModel(relay.id, key.id, index, { name: e.target.value })}
                                                />
                                              </label>
                                              <div className="pi-relay-model-side-actions">
                                                <Tooltip content="从 models.dev 自动填入显示名、上下文窗口、最大输出与能力"><button
                                                  type="button"
                                                  className="button-secondary pi-relay-lookup-btn"
                                                  disabled={!m.id.trim() || isLookingUp}
                                                  onClick={() => void handleLookupModel(relay.id, key.id, index, m.id)}
                                                >
                                                  {isLookingUp ? <Loader2 size={12} className="spin" /> : <Wand2 size={12} />}
                                                  {isLookingUp ? '查询中…' : '填入信息'}
                                                </button></Tooltip>
                                                <Tooltip content="删除模型"><button
                                                  type="button"
                                                  className="remote-host-icon-btn is-danger pi-relay-model-del"
                                                  aria-label="删除模型"
                                                  onClick={() =>
                                                    updateKey(relay.id, key.id, {
                                                      models: key.models.filter((_, idx) => idx !== index),
                                                    })
                                                  }
                                                >
                                                  <Trash2 size={13} />
                                                </button></Tooltip>
                                              </div>
                                            </div>

                                            <div className="pi-relay-model-grid">
                                              <label className="pi-relay-mini-field">
                                                <span>上下文窗口</span>
                                                <input
                                                  className="field-input mono-input"
                                                  aria-label="上下文窗口"
                                                  inputMode="numeric"
                                                  placeholder="默认 128000"
                                                  value={m.contextWindow}
                                                  onChange={(e) =>
                                                    updateModel(relay.id, key.id, index, { contextWindow: e.target.value })
                                                  }
                                                />
                                              </label>
                                              <label className="pi-relay-mini-field">
                                                <span>最大输出</span>
                                                <input
                                                  className="field-input mono-input"
                                                  aria-label="最大输出"
                                                  inputMode="numeric"
                                                  placeholder="默认 16384"
                                                  value={m.maxTokens}
                                                  onChange={(e) =>
                                                    updateModel(relay.id, key.id, index, { maxTokens: e.target.value })
                                                  }
                                                />
                                              </label>
                                              <div className="pi-relay-mini-field">
                                                <span>能力</span>
                                                <div className="pi-relay-cap-group" role="group" aria-label="模型能力">
                                                  <Tooltip content="推理 / 思考" description={m.reasoning ? '已开启' : '未开启'}><button
                                                    type="button"
                                                    role="checkbox"
                                                    aria-checked={m.reasoning}
                                                    aria-label="推理 / 思考"
                                                    className={`pi-relay-cap-icon-btn ${m.reasoning ? 'is-on' : ''}`}
                                                    onClick={() => updateModel(relay.id, key.id, index, { reasoning: !m.reasoning })}
                                                  >
                                                    <Brain size={14} />
                                                  </button></Tooltip>
                                                  <Tooltip content="图片输入" description={m.imageInput ? '已开启' : '未开启'}><button
                                                    type="button"
                                                    role="checkbox"
                                                    aria-checked={!!m.imageInput}
                                                    aria-label="图片输入"
                                                    className={`pi-relay-cap-icon-btn ${m.imageInput ? 'is-on' : ''}`}
                                                    onClick={() => updateModel(relay.id, key.id, index, { imageInput: !m.imageInput })}
                                                  >
                                                    <ImageIcon size={14} />
                                                  </button></Tooltip>
                                                </div>
                                              </div>
                                            </div>
                                          </div>
                                        )
                                      })}
                                      <button
                                        type="button"
                                        className="text-button pi-relay-add-model-btn"
                                        onClick={() =>
                                          updateKey(relay.id, key.id, { models: [...key.models, createEmptyPiModel()] })
                                        }
                                      >
                                        <Plus size={13} /> 添加模型
                                      </button>
                                    </div>
                                  </section>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      </section>
                    ))}
                  </div>
                )}
              </section>

              {pendingRemovedProviders.length > 0 && (
                <section className="pi-relay-card pi-relay-other-card">
                  <div className="pi-relay-card-head">
                    <h4>待删除的 Provider（确认应用后生效）</h4>
                  </div>
                  <div className="pi-relay-other-list">
                    {pendingRemovedProviders.map((p) => (
                      <div key={p.providerId} className="pi-relay-other-item">
                        <div className="pi-relay-other-top">
                          <strong>{p.name || p.providerId} · {p.providerId}</strong>
                          <button type="button" className="button-secondary pi-relay-compact-btn pi-relay-other-remove" onClick={() => restoreOtherProvider(p)}>
                            撤销删除
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {otherProviders.length > 0 && (
                <section className="pi-relay-card pi-relay-other-card">
                  <div className="pi-relay-card-head">
                    <h4>主机其他已有 Provider</h4>
                    <span className="pi-relay-count-pill">共 {otherProviders.length} 个 · 未删除的保存时保留不动</span>
                  </div>
                  <div className="pi-relay-other-list">
                    {otherProviders.map((p) => (
                      <div key={p.providerId} className="pi-relay-other-item">
                        <div className="pi-relay-other-top">
                          <RelayBrandIcon
                            id={p.providerId}
                            name={p.name}
                            baseUrl={p.baseUrl}
                            size={14}
                          />
                          <strong>{p.name || p.providerId}</strong>
                          <span className="pi-relay-key-label-tag">{p.api}</span>
                          {p.hasSecret && <span className="pi-relay-secret-saved-tag">已配置密钥</span>}
                          <Tooltip content={`删除 Provider ${p.providerId}`} description="确认应用后生效"><button
                            type="button"
                            className="remote-host-icon-btn is-danger pi-relay-other-remove"
                            aria-label={`删除 Provider ${p.providerId}`}
                            onClick={() => removeOtherProvider(p)}
                          >
                            <Trash2 size={14} />
                          </button></Tooltip>
                        </div>
                        {p.baseUrl && <div className="pi-relay-other-url">{p.baseUrl}</div>}
                        <div className="pi-relay-other-models">
                          {p.models.length > 0
                            ? p.models.map((m) => m.id).filter(Boolean).join(' · ')
                            : '未列出模型'}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          ) : (
            <div className="pi-relay-review">
              <div className="pi-relay-card">
                <div className="pi-relay-card-head">
                  <h4>确认应用到「{host?.name}」</h4>
                </div>
                <div className="pi-relay-review-grid">
                  <div className="pi-relay-review-item">
                    <span>目标主机</span>
                    <strong>{host?.name}</strong>
                  </div>
                  <div className="pi-relay-review-item">
                    <span>中转站</span>
                    <strong>{draft.relays.length} 个</strong>
                  </div>
                  <div className="pi-relay-review-item">
                    <span>写入路径</span>
                    <code>~/.pi/agent/models.json</code>
                  </div>
                  <div className="pi-relay-review-item">
                    <span>覆盖规模</span>
                    <strong>
                      {totalKeys} 把 Key · {totalModels} 个模型
                    </strong>
                  </div>
                </div>
                <ul className="pi-relay-review-relays">
                  {draft.relays.map((relay) => (
                    <li key={relay.id}>
                      <strong>{relayLabel(relay)}</strong>
                      <span>{relay.api}</span>
                      <code>{relay.baseUrl}</code>
                      <span>{relay.keys.length} 把 Key</span>
                    </li>
                  ))}
                </ul>
                <p className="pi-relay-review-note">
                  {draft.removedProviderIds?.length
                    ? `将从目标主机删除 Provider：${draft.removedProviderIds.join('、')}。其余已有 Provider 保留。`
                    : '其他已有 Provider 将完整保留。'}写入前会自动将原配置备份至本地数据目录，若备份失败则中止写入。
                </p>
              </div>

              <div className="pi-relay-banner is-warning">
                <AlertTriangle size={14} />
                <span>
                  目标主机 Pi 配置含明文密钥；更改后现有 Pi 会话可能需要重启才能加载新模型。待删除的中转站、Key 和 Provider 将从目标主机 Pi 配置中移除。
                </span>
              </div>

              <label className={`pi-relay-confirm-card ${confirmed ? 'is-checked' : ''}`}>
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                <span>我已核对目标主机、配置内容与覆盖范围</span>
              </label>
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

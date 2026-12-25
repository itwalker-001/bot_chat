import {
  AlertTriangle,
  Brain,
  ExternalLink,
  Eye,
  EyeOff,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  Wand2,
} from 'lucide-react'
import type { PiRelayApi, PiRelayEntryDraft, PiRelayModel } from '../../shared/ipc'
import {
  createEmptyPiModel,
  hasV1Suffix,
  isClaudeModelId,
  needsAnthropicAdaptiveThinking,
  PI_RELAY_API_LABELS,
  resolveModelApiOverridePatch,
  stripV1Suffix,
} from '../../shared/pi-relay-preset'
import { RelayBrandIcon } from './ModelFields'
import { Tooltip } from './Tooltip'
import { relayLabel } from './PiRelayReviewAndProviders'

export interface PiRelayCardProps {
  relay: PiRelayEntryDraft
  relayIndex: number
  visibleSecrets: Record<string, boolean>
  lookingUpModel: Record<string, boolean>
  refreshingModelsDev: boolean
  onRefreshModelsDev: () => void
  onToggleSecret: (keyId: string) => void
  onUpdateRelay: (relayId: string, patch: Partial<PiRelayEntryDraft>) => void
  onRemoveRelay: (relay: PiRelayEntryDraft) => void
  onAddKey: (relayId: string) => void
  onUpdateKey: (relayId: string, keyId: string, patch: Partial<PiRelayEntryDraft['keys'][number]>) => void
  onRemoveKey: (relayId: string, key: PiRelayEntryDraft['keys'][number]) => void
  onUpdateModel: (relayId: string, keyId: string, index: number, patch: Partial<PiRelayModel>) => void
  onLookupModel: (relayId: string, keyId: string, index: number, modelId: string) => void
}

export function PiRelayCard({
  relay,
  relayIndex,
  visibleSecrets,
  lookingUpModel,
  refreshingModelsDev,
  onRefreshModelsDev,
  onToggleSecret,
  onUpdateRelay,
  onRemoveRelay,
  onAddKey,
  onUpdateKey,
  onRemoveKey,
  onUpdateModel,
  onLookupModel,
}: PiRelayCardProps) {
  return (
    <section className="pi-relay-card">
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
            onClick={() => onRemoveRelay(relay)}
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
            onChange={(e) => onUpdateRelay(relay.id, { name: e.target.value })}
          />
        </div>
        <div>
          <label className="field-label" htmlFor={`pi-relay-api-${relay.id}`}>API 协议</label>
          <select
            id={`pi-relay-api-${relay.id}`}
            className="field-input pi-relay-select"
            value={relay.api}
            onChange={(e) => onUpdateRelay(relay.id, { api: e.target.value as PiRelayEntryDraft['api'] })}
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
          placeholder={
            relay.api === 'anthropic-messages'
              ? 'https://api.example.com（通常不含 /v1）'
              : 'https://api.example.com/v1'
          }
          value={relay.baseUrl}
          onChange={(e) => onUpdateRelay(relay.id, { baseUrl: e.target.value })}
        />
        {relay.api === 'anthropic-messages' && (
          hasV1Suffix(relay.baseUrl) ? (
            <div className="pi-relay-inline-hint is-warning">
              <AlertTriangle size={12} />
              <span>
                Anthropic Messages 会自动拼接 <code>/v1/messages</code>，Base URL 末尾带 <code>/v1</code> 可能导致 404。
              </span>
              <button
                type="button"
                className="pi-relay-inline-action"
                onClick={() => onUpdateRelay(relay.id, { baseUrl: stripV1Suffix(relay.baseUrl) })}
              >
                去掉 /v1
              </button>
            </div>
          ) : (
            <div className="pi-relay-inline-hint">
              <span>
                Anthropic Messages 会自动拼接 <code>/v1/messages</code>，通常填写不含 <code>/v1</code> 的根地址。
              </span>
            </div>
          )
        )}
      </div>

      <div className="pi-relay-section">
        <div className="pi-relay-section-head">
          <div className="pi-relay-section-title">
            <h4>密钥与模型</h4>
          </div>
          <button
            type="button"
            className="button-secondary pi-relay-compact-btn"
            onClick={() => onAddKey(relay.id)}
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
              onClick={() => onAddKey(relay.id)}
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
                      <span>
                        {key.providerId && key.providerId !== `botchat-${key.id}`
                          ? `原有配置 · ${key.providerId}`
                          : `Key #${i + 1}`}
                      </span>
                      {key.label.trim() && key.label.trim() !== key.providerId && (
                        <span className="pi-relay-key-label-tag">{key.label.trim()}</span>
                      )}
                      {key.hasSecret && <span className="pi-relay-secret-saved-tag">已保存密钥</span>}
                    </div>
                    <Tooltip content="删除此 Key">
                      <button
                        type="button"
                        className="remote-host-icon-btn is-danger"
                        aria-label="删除 Key"
                        onClick={() => onRemoveKey(relay.id, key)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </Tooltip>
                  </div>

                  <div className="pi-relay-grid-2">
                    <div>
                      <label className="field-label">Key 名称</label>
                      <input
                        className="field-input"
                        value={key.label}
                        placeholder={`Key ${i + 1}`}
                        onChange={(e) => onUpdateKey(relay.id, key.id, { label: e.target.value })}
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
                          onChange={(e) => onUpdateKey(relay.id, key.id, { secret: e.target.value })}
                        />
                        <button
                          type="button"
                          className="password-eye"
                          aria-label={showSecret ? '隐藏密钥' : '显示密钥'}
                          onClick={() => onToggleSecret(key.id)}
                        >
                          {showSecret ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="pi-relay-models-wrap">
                    <div className="pi-relay-models-bar">
                      <span className="pi-relay-models-title">模型列表</span>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        <Tooltip content="强制从 models.dev 刷新本地缓存（平时优先使用本地缓存，不实时请求）">
                          <button
                            type="button"
                            className="button-secondary pi-relay-lookup-btn"
                            disabled={refreshingModelsDev}
                            onClick={onRefreshModelsDev}
                          >
                            <RefreshCw size={12} className={refreshingModelsDev ? 'spin' : undefined} />
                            {refreshingModelsDev ? '刷新中…' : '刷新模型库'}
                          </button>
                        </Tooltip>
                        <a
                          className="pi-relay-models-source"
                          href="https://models.dev"
                          target="_blank"
                          rel="noreferrer"
                        >
                          来源：models.dev <ExternalLink size={11} />
                        </a>
                      </div>
                    </div>
                    {key.models.map((m, index) => {
                      const lookupToken = `${relay.id}:${key.id}:${index}`
                      const isLookingUp = !!lookingUpModel[lookupToken]
                      const effectiveApi: PiRelayApi = m.api || relay.api
                      const effectiveBaseUrl = m.baseUrl?.trim() || relay.baseUrl.trim()
                      const showAnthropicV1Warn =
                        effectiveApi === 'anthropic-messages' && hasV1Suffix(effectiveBaseUrl)
                      const showAdaptiveThinkingWarn =
                        effectiveApi === 'anthropic-messages' &&
                        needsAnthropicAdaptiveThinking(m.id) &&
                        !m.forceAdaptiveThinking
                      const showClaudeProtocolHint =
                        !showAnthropicV1Warn &&
                        effectiveApi === 'openai-completions' &&
                        isClaudeModelId(m.id)
                      const baseUrlPlaceholder =
                        effectiveApi === 'anthropic-messages' && hasV1Suffix(relay.baseUrl)
                          ? `建议不含 /v1，例如 ${stripV1Suffix(relay.baseUrl)}`
                          : `留空跟随中转站（${relay.baseUrl.trim() || (effectiveApi === 'anthropic-messages' ? 'https://api.example.com' : 'https://api.example.com/v1')}）`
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
                                onChange={(e) => onUpdateModel(relay.id, key.id, index, { id: e.target.value })}
                              />
                            </label>
                            <label className="pi-relay-mini-field">
                              <span>显示名</span>
                              <input
                                className="field-input"
                                aria-label="显示名"
                                value={m.name ?? ''}
                                placeholder="可选，默认同 ID"
                                onChange={(e) => onUpdateModel(relay.id, key.id, index, { name: e.target.value })}
                              />
                            </label>
                            <div className="pi-relay-model-side-actions">
                              <Tooltip content="从本地 models.dev 缓存填入显示名、上下文窗口、最大输出与能力（首次自动拉取）">
                                <button
                                  type="button"
                                  className="button-secondary pi-relay-lookup-btn"
                                  disabled={!m.id.trim() || isLookingUp}
                                  onClick={() => onLookupModel(relay.id, key.id, index, m.id)}
                                >
                                  {isLookingUp ? <Loader2 size={12} className="spin" /> : <Wand2 size={12} />}
                                  {isLookingUp ? '查询中…' : '填入信息'}
                                </button>
                              </Tooltip>
                              <Tooltip content="删除模型">
                                <button
                                  type="button"
                                  className="remote-host-icon-btn is-danger pi-relay-model-del"
                                  aria-label="删除模型"
                                  onClick={() =>
                                    onUpdateKey(relay.id, key.id, {
                                      models: key.models.filter((_, idx) => idx !== index),
                                    })
                                  }
                                >
                                  <Trash2 size={13} />
                                </button>
                              </Tooltip>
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
                                  onUpdateModel(relay.id, key.id, index, { contextWindow: e.target.value })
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
                                  onUpdateModel(relay.id, key.id, index, { maxTokens: e.target.value })
                                }
                              />
                            </label>
                            <div className="pi-relay-mini-field">
                              <span>能力</span>
                              <div className="pi-relay-cap-group" role="group" aria-label="模型能力">
                                <Tooltip content="推理 / 思考" description={m.reasoning ? '已开启' : '未开启'}>
                                  <button
                                    type="button"
                                    role="checkbox"
                                    aria-checked={m.reasoning}
                                    aria-label="推理 / 思考"
                                    className={`pi-relay-cap-icon-btn ${m.reasoning ? 'is-on' : ''}`}
                                    onClick={() =>
                                      onUpdateModel(relay.id, key.id, index, { reasoning: !m.reasoning })
                                    }
                                  >
                                    <Brain size={14} />
                                  </button>
                                </Tooltip>
                                <Tooltip content="图片输入" description={m.imageInput ? '已开启' : '未开启'}>
                                  <button
                                    type="button"
                                    role="checkbox"
                                    aria-checked={!!m.imageInput}
                                    aria-label="图片输入"
                                    className={`pi-relay-cap-icon-btn ${m.imageInput ? 'is-on' : ''}`}
                                    onClick={() =>
                                      onUpdateModel(relay.id, key.id, index, { imageInput: !m.imageInput })
                                    }
                                  >
                                    <ImageIcon size={14} />
                                  </button>
                                </Tooltip>
                              </div>
                            </div>
                          </div>

                          <div className="pi-relay-model-override-grid">
                            <label className="pi-relay-mini-field">
                              <span>API 协议（可选覆盖）</span>
                              <select
                                className="field-input pi-relay-select"
                                aria-label="模型 API 协议"
                                value={m.api ?? ''}
                                onChange={(e) =>
                                  onUpdateModel(
                                    relay.id,
                                    key.id,
                                    index,
                                    resolveModelApiOverridePatch(
                                      m,
                                      e.target.value as PiRelayApi | '',
                                      relay.baseUrl,
                                      relay.api,
                                    ),
                                  )
                                }
                              >
                                <option value="">跟随中转站（{PI_RELAY_API_LABELS[relay.api]}）</option>
                                <option value="openai-completions">OpenAI Completions</option>
                                <option value="openai-responses">OpenAI Responses</option>
                                <option value="anthropic-messages">Anthropic Messages</option>
                              </select>
                            </label>
                            <label className="pi-relay-mini-field">
                              <span>独立 Base URL（可选覆盖）</span>
                              <input
                                type="url"
                                className="field-input mono-input"
                                aria-label="独立 Base URL"
                                placeholder={baseUrlPlaceholder}
                                value={m.baseUrl ?? ''}
                                onChange={(e) =>
                                  onUpdateModel(relay.id, key.id, index, { baseUrl: e.target.value })
                                }
                              />
                            </label>
                          </div>

                          {effectiveApi === 'anthropic-messages' && (
                            <label className="pi-relay-compat-toggle">
                              <input
                                type="checkbox"
                                checked={!!m.forceAdaptiveThinking}
                                onChange={(e) =>
                                  onUpdateModel(relay.id, key.id, index, {
                                    forceAdaptiveThinking: e.target.checked,
                                  })
                                }
                              />
                              <span>
                                启用自适应思考（<code>compat.forceAdaptiveThinking</code>，Claude 4.6+ / 5.x 必需）
                              </span>
                            </label>
                          )}

                          {showAdaptiveThinkingWarn && (
                            <div className="pi-relay-inline-hint is-warning">
                              <AlertTriangle size={12} />
                              <span>
                                Claude 4.6+ / 5.x 在自定义 Anthropic 中转站下需启用 <code>forceAdaptiveThinking</code>，否则可能报 <code>thinking.enabled</code> 400。
                              </span>
                              <button
                                type="button"
                                className="pi-relay-inline-action"
                                onClick={() =>
                                  onUpdateModel(relay.id, key.id, index, {
                                    forceAdaptiveThinking: true,
                                  })
                                }
                              >
                                开启自适应思考
                              </button>
                            </div>
                          )}

                          {showAnthropicV1Warn && (
                            <div className="pi-relay-inline-hint is-warning">
                              <AlertTriangle size={12} />
                              <span>
                                当前生效协议为 Anthropic Messages（自动拼接 <code>/v1/messages</code>），生效地址末尾含 <code>/v1</code> 可能导致 404。
                              </span>
                              <button
                                type="button"
                                className="pi-relay-inline-action"
                                onClick={() =>
                                  onUpdateModel(relay.id, key.id, index, {
                                    baseUrl: stripV1Suffix(effectiveBaseUrl),
                                  })
                                }
                              >
                                设为不含 /v1
                              </button>
                            </div>
                          )}

                          {showClaudeProtocolHint && (
                            <div className="pi-relay-inline-hint">
                              <span>
                                Claude 模型在部分中转站需使用 Anthropic Messages 协议（否则可能报 <code>tools.0</code> 400）。
                              </span>
                              <button
                                type="button"
                                className="pi-relay-inline-action"
                                onClick={() =>
                                  onUpdateModel(
                                    relay.id,
                                    key.id,
                                    index,
                                    resolveModelApiOverridePatch(m, 'anthropic-messages', relay.baseUrl, relay.api),
                                  )
                                }
                              >
                                切为 Anthropic Messages
                              </button>
                            </div>
                          )}
                        </div>
                      )
                    })}
                    <button
                      type="button"
                      className="text-button pi-relay-add-model-btn"
                      onClick={() =>
                        onUpdateKey(relay.id, key.id, { models: [...key.models, createEmptyPiModel()] })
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
  )
}

import { Check, Download, Eye, EyeOff, KeyRound, Loader2, Trash2 } from 'lucide-react'
import type { ClaudeAuthHeaderMode, CliRelayEngine, CliRelayProfileDraft } from '@shared/cli-relay'
import { RelayBrandIcon } from './ModelFields'
import { Tooltip } from './Tooltip'
import type { CliEngineMeta } from './cliRelayMeta'

export function CliRelayProfileCard({
  engine,
  meta,
  relay,
  isEnabled,
  isActive,
  isOnlyEnabledSource,
  showSecret,
  isFetching,
  saving,
  isRemoteDisconnected,
  modelsText,
  onToggleEnabled,
  onSelectActive,
  onRemove,
  onUpdate,
  onToggleShowSecret,
  onFetchGeminiModels,
  onChangeModelsText,
}: {
  engine: CliRelayEngine
  meta: CliEngineMeta
  relay: CliRelayProfileDraft
  isEnabled: boolean
  isActive: boolean
  isOnlyEnabledSource: boolean
  showSecret: boolean
  isFetching: boolean
  saving: boolean
  isRemoteDisconnected: boolean
  modelsText: string
  onToggleEnabled: (nextEnabled: boolean) => void
  onSelectActive: () => void
  onRemove: () => void
  onUpdate: (patch: Partial<CliRelayProfileDraft>) => void
  onToggleShowSecret: () => void
  onFetchGeminiModels: () => void
  onChangeModelsText: (nextText: string) => void
}) {
  const hasV1Suffix = /\/v1\/?$/i.test(relay.baseUrl.trim())

  return (
    <section
      className={`pi-relay-key-card cli-profile-card ${isActive ? 'is-selected' : ''} ${!isEnabled ? 'is-disabled-official' : ''}`}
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
          <Tooltip
            content={
              isOnlyEnabledSource
                ? '至少需保持官方账号或一个中转站处于启用状态'
                : isEnabled
                  ? '停用后将在模型列表中隐藏此中转站，配置与密钥保留'
                  : '启用后将在模型列表中显示此中转站'
            }
          >
            <label className={`cli-official-switch ${isOnlyEnabledSource ? 'is-locked' : ''}`}>
              <input
                type="checkbox"
                checked={isEnabled}
                disabled={saving || isOnlyEnabledSource}
                onChange={(e) => onToggleEnabled(e.target.checked)}
              />
              <span>启用</span>
            </label>
          </Tooltip>
          <button
            type="button"
            className={
              isActive
                ? 'button-secondary pi-relay-compact-btn is-active-switch'
                : 'button-secondary pi-relay-compact-btn'
            }
            disabled={!isEnabled || isActive || saving}
            onClick={onSelectActive}
          >
            {isActive ? (
              <>
                <Check size={13} /> 当前默认
              </>
            ) : (
              '切换为默认'
            )}
          </button>
          <Tooltip content="删除此中转站（不影响官方账号）">
            <button
              type="button"
              className="remote-host-icon-btn is-danger"
              aria-label="删除中转站"
              onClick={onRemove}
            >
              <Trash2 size={14} />
            </button>
          </Tooltip>
        </div>
      </div>

      <div className="pi-relay-grid-2">
        <div>
          <label className="field-label">中转站名称</label>
          <input
            className="field-input"
            value={relay.name}
            placeholder="例如：米醋"
            onChange={(e) => onUpdate({ name: e.target.value })}
          />
        </div>
        <div>
          <label className="field-label">Base URL</label>
          <input
            type="url"
            className="field-input mono-input"
            value={relay.baseUrl}
            placeholder={meta.urlPlaceholder}
            onChange={(e) => onUpdate({ baseUrl: e.target.value })}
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
              onChange={(e) => onUpdate({ secret: e.target.value })}
            />
            <button
              type="button"
              className="password-eye"
              aria-label={showSecret ? '隐藏密钥' : '显示密钥'}
              onClick={onToggleShowSecret}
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
                onUpdate({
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
              onChange={(e) => onUpdate({ defaultSonnetModel: e.target.value })}
            />
            <input
              className="field-input mono-input"
              placeholder="Opus 默认映射（可留空）"
              value={relay.defaultOpusModel ?? ''}
              onChange={(e) => onUpdate({ defaultOpusModel: e.target.value })}
            />
            <input
              className="field-input mono-input"
              placeholder="Haiku 默认映射（可留空）"
              value={relay.defaultHaikuModel ?? ''}
              onChange={(e) => onUpdate({ defaultHaikuModel: e.target.value })}
            />
          </div>
        </div>
      )}

      <div className="cli-models-editor">
        <div className="pi-relay-models-bar">
          <span className="pi-relay-models-title">可用模型列表（{relay.models.length} 个）</span>
          {(engine === 'gemini' || engine === 'agy') && (
            <Tooltip content="向 Base URL 的 /v1beta/models 拉取可用模型">
              <button
                type="button"
                className="button-secondary pi-relay-lookup-btn"
                disabled={!relay.baseUrl.trim() || isFetching || isRemoteDisconnected}
                onClick={onFetchGeminiModels}
              >
                {isFetching ? <Loader2 size={12} className="spin" /> : <Download size={12} />}
                {isFetching ? '拉取中…' : '拉取 /v1beta/models'}
              </button>
            </Tooltip>
          )}
        </div>
        <textarea
          className="field-textarea cli-models-textarea mono-input"
          rows={engine === 'agy' ? 4 : 3}
          placeholder={meta.modelsPlaceholder}
          value={modelsText}
          onChange={(e) => onChangeModelsText(e.target.value)}
        />
      </div>
    </section>
  )
}

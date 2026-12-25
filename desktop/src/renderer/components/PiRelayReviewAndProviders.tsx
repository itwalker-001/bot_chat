import { AlertTriangle, Trash2 } from 'lucide-react'
import type { HostConfig } from '../../shared/types'
import type { PiExistingProvider, PiRelayDraft, PiRelayEntryDraft } from '../../shared/ipc'
import { RelayBrandIcon } from './ModelFields'
import { Tooltip } from './Tooltip'

const normalizeBaseUrl = (value: string) => value.trim().replace(/\/+$/, '')
const positive = (n: string) => !n || (/^[1-9]\d*$/.test(n) && Number.isSafeInteger(Number(n)))

export function relayLabel(relay: PiRelayEntryDraft) {
  return relay.name.trim() || '未命名中转站'
}

export function validatePiRelayDraft(draft: PiRelayDraft): string {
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
    if (labels.some((l) => !l) || new Set(labels).size !== labels.length) {
      return `「${name}」的 Key 名称不能为空或重复`
    }
    if (relay.keys.some((k) => !k.hasSecret && !k.secret.trim())) return `请为「${name}」中新建的 Key 填写密钥`
    if (
      relay.keys.some(
        (k) =>
          !k.models.length ||
          k.models.some((m) => !m.id.trim()) ||
          new Set(k.models.map((m) => m.id.trim())).size !== k.models.length,
      )
    ) {
      return `「${name}」每把 Key 须配置至少一个模型且 ID 不重复`
    }
    const invalidModelUrl = relay.keys
      .flatMap((k) => k.models)
      .find((m) => m.baseUrl?.trim() && !/^https?:\/\/[^\s/]+(?:\/[^\s]*)?$/i.test(m.baseUrl.trim()))
    if (invalidModelUrl) {
      return `「${name}」模型「${invalidModelUrl.id.trim() || '未命名'}」的独立 Base URL 无效`
    }
    if (
      relay.keys.some((k) =>
        k.models.some(
          (m) =>
            !positive(m.contextWindow) ||
            !positive(m.maxTokens) ||
            (m.contextWindow && m.maxTokens && Number(m.maxTokens) > Number(m.contextWindow)),
        ),
      )
    ) {
      return `「${name}」模型参数须为正整数，且最大输出不得超过上下文窗口`
    }
  }
  return ''
}

export function PiRelayExistingProviders({
  otherProviders,
  pendingRemovedProviders,
  onRemoveProvider,
  onRestoreProvider,
}: {
  otherProviders: PiExistingProvider[]
  pendingRemovedProviders: PiExistingProvider[]
  onRemoveProvider: (provider: PiExistingProvider) => void
  onRestoreProvider: (provider: PiExistingProvider) => void
}) {
  return (
    <>
      {pendingRemovedProviders.length > 0 && (
        <section className="pi-relay-card pi-relay-other-card">
          <div className="pi-relay-card-head">
            <h4>待删除的 Provider（确认应用后生效）</h4>
          </div>
          <div className="pi-relay-other-list">
            {pendingRemovedProviders.map((p) => (
              <div key={p.providerId} className="pi-relay-other-item">
                <div className="pi-relay-other-top">
                  <strong>
                    {p.name || p.providerId} · {p.providerId}
                  </strong>
                  <button
                    type="button"
                    className="button-secondary pi-relay-compact-btn pi-relay-other-remove"
                    onClick={() => onRestoreProvider(p)}
                  >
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
                  <RelayBrandIcon id={p.providerId} name={p.name} baseUrl={p.baseUrl} size={14} />
                  <strong>{p.name || p.providerId}</strong>
                  <span className="pi-relay-key-label-tag">{p.api}</span>
                  {p.hasSecret && <span className="pi-relay-secret-saved-tag">已配置密钥</span>}
                  <Tooltip content={`删除 Provider ${p.providerId}`} description="确认应用后生效">
                    <button
                      type="button"
                      className="remote-host-icon-btn is-danger pi-relay-other-remove"
                      aria-label={`删除 Provider ${p.providerId}`}
                      onClick={() => onRemoveProvider(p)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </Tooltip>
                </div>
                {p.baseUrl && <div className="pi-relay-other-url">{p.baseUrl}</div>}
                <div className="pi-relay-other-models">
                  {p.models.length > 0
                    ? p.models
                        .map((m) => m.id)
                        .filter(Boolean)
                        .join(' · ')
                    : '未列出模型'}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  )
}

export function PiRelayReviewPane({
  host,
  draft,
  totalKeys,
  totalModels,
  confirmed,
  onConfirmedChange,
}: {
  host: HostConfig | undefined
  draft: PiRelayDraft
  totalKeys: number
  totalModels: number
  confirmed: boolean
  onConfirmedChange: (checked: boolean) => void
}) {
  return (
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
          {draft.relays.map((relay) => {
            const overrideCount = relay.keys.reduce(
              (count, key) => count + key.models.filter((m) => Boolean(m.api || m.baseUrl?.trim())).length,
              0,
            )
            return (
              <li key={relay.id}>
                <strong>{relayLabel(relay)}</strong>
                <span>{relay.api}</span>
                <code>{relay.baseUrl}</code>
                <span>{relay.keys.length} 把 Key</span>
                {overrideCount > 0 && <span>含 {overrideCount} 个独立协议/地址模型</span>}
              </li>
            )
          })}
        </ul>
        <p className="pi-relay-review-note">
          {draft.removedProviderIds?.length
            ? `将从目标主机删除 Provider：${draft.removedProviderIds.join('、')}。其余已有 Provider 保留。`
            : '其他已有 Provider 将完整保留。'}
          写入前会自动将原配置备份至本地数据目录，若备份失败则中止写入。
        </p>
      </div>

      <div className="pi-relay-banner is-warning">
        <AlertTriangle size={14} />
        <span>
          目标主机 Pi 配置含明文密钥；确认应用后将自动重启目标主机现有的 Pi 会话进程以加载新配置（对话记录会保留）。待删除的中转站、Key 和 Provider
          将从目标主机 Pi 配置中移除。
        </span>
      </div>

      <label className={`pi-relay-confirm-card ${confirmed ? 'is-checked' : ''}`}>
        <input type="checkbox" checked={confirmed} onChange={(e) => onConfirmedChange(e.target.checked)} />
        <span>我已核对目标主机、配置内容与覆盖范围</span>
      </label>
    </div>
  )
}

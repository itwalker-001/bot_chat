import { useEffect, useRef, useState, type ClipboardEvent } from 'react'
import {
  Check,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  KeyRound,
  List,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  Wand2,
} from 'lucide-react'
import type { ClaudeAuthHeaderMode, CliRelayEngine, CliRelayModelMeta, CliRelayProfileDraft } from '@shared/cli-relay'
import { RelayBrandIcon } from './ModelFields'
import { Tooltip } from './Tooltip'
import {
  buildCliRelayModelsPayload,
  createCliModelRow,
  parseCliRelayModelsText,
  preserveCliRelayModelMeta,
  syncCliRelayModelRows,
  type CliEngineMeta,
  type CliRelayModelRow,
} from './cliRelayMeta'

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
  lookingUpModel,
  refreshingModelsDev,
  onToggleEnabled,
  onSelectActive,
  onRemove,
  onUpdate,
  onToggleShowSecret,
  onFetchGeminiModels,
  onRefreshModelsDev,
  onLookupModel,
  onChangeModels,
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
  lookingUpModel: Record<string, boolean>
  refreshingModelsDev: boolean
  onToggleEnabled: (nextEnabled: boolean) => void
  onSelectActive: () => void
  onRemove: () => void
  onUpdate: (patch: Partial<CliRelayProfileDraft>) => void
  onToggleShowSecret: () => void
  onFetchGeminiModels: () => void
  onRefreshModelsDev: () => void
  onLookupModel: (rowKey: string, modelId: string) => Promise<{ name?: string; contextWindow?: string } | null>
  onChangeModels: (nextModels: string[], nextModelMeta?: Record<string, CliRelayModelMeta>) => void
}) {
  const hasV1Suffix = /\/v1\/?$/i.test(relay.baseUrl.trim())
  const [rows, setRows] = useState<CliRelayModelRow[]>(() =>
    relay.models.map((id) => createCliModelRow(id, relay.modelMeta?.[id])),
  )
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const [focusRowId, setFocusRowId] = useState<string | null>(null)
  const [bulkMode, setBulkMode] = useState(false)
  const [bulkText, setBulkText] = useState(() => relay.models.join('\n'))

  useEffect(() => {
    setRows((prev) => syncCliRelayModelRows(prev, relay.models, relay.modelMeta))
  }, [relay.models, relay.modelMeta])

  useEffect(() => {
    if (!focusRowId) return
    const input = document.getElementById(`cli-model-id-${relay.id}-${focusRowId}`)
    input?.focus()
    setFocusRowId(null)
  }, [focusRowId, relay.id])

  useEffect(() => {
    if (!bulkMode) return
    const parsed = parseCliRelayModelsText(bulkText)
    const same = parsed.length === relay.models.length && parsed.every((id, idx) => id === relay.models[idx])
    if (!same) {
      setBulkText(relay.models.join('\n'))
    }
  }, [bulkMode, relay.models])

  function emitRows(nextRows: CliRelayModelRow[]) {
    setRows(nextRows)
    const payload = buildCliRelayModelsPayload(nextRows)
    onChangeModels(payload.models, payload.modelMeta)
  }

  function handleAddRow() {
    const nextRow = createCliModelRow()
    setRows((prev) => [...prev, nextRow])
    setFocusRowId(nextRow.rowId)
  }

  function handleUpdateRow(rowId: string, patch: Partial<Pick<CliRelayModelRow, 'id' | 'name' | 'contextWindow'>>) {
    const nextRows = rows.map((row) => (row.rowId === rowId ? { ...row, ...patch } : row))
    emitRows(nextRows)
  }

  function handleRemoveRow(rowId: string) {
    emitRows(rows.filter((row) => row.rowId !== rowId))
  }

  function handleModelIdPaste(rowId: string, e: ClipboardEvent<HTMLInputElement>) {
    const pasted = e.clipboardData.getData('text')
    if (!/[\r\n,]/.test(pasted)) return
    const ids = parseCliRelayModelsText(pasted)
    if (ids.length <= 1) return
    e.preventDefault()
    const existingIds = new Set(rows.filter((r) => r.rowId !== rowId).map((r) => r.id.trim()).filter(Boolean))
    const uniqueIncoming = ids.filter((id) => !existingIds.has(id))
    if (uniqueIncoming.length === 0) return
    const nextRows: CliRelayModelRow[] = []
    for (const row of rows) {
      if (row.rowId !== rowId) {
        nextRows.push(row)
        continue
      }
      nextRows.push({ ...row, id: uniqueIncoming[0] })
      for (let i = 1; i < uniqueIncoming.length; i++) {
        nextRows.push(createCliModelRow(uniqueIncoming[i], relay.modelMeta?.[uniqueIncoming[i]]))
      }
    }
    emitRows(nextRows)
  }

  async function handleLookupRow(row: CliRelayModelRow) {
    const trimmed = row.id.trim()
    if (!trimmed) return
    const token = `${relay.id}:${row.rowId}`
    const info = await onLookupModel(token, trimmed)
    if (!info) return
    const nextRows = rowsRef.current.map((item) =>
      item.rowId === row.rowId
        ? {
            ...item,
            name: info.name || item.name,
            contextWindow: info.contextWindow || item.contextWindow,
          }
        : item,
    )
    emitRows(nextRows)
  }

  function toggleBulkMode() {
    if (!bulkMode) {
      setBulkText(relay.models.join('\n'))
      setBulkMode(true)
    } else {
      setBulkMode(false)
    }
  }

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

      <div className="pi-relay-models-wrap cli-models-editor">
        <div className="pi-relay-models-bar cli-models-bar">
          <span className="pi-relay-models-title">模型列表（{relay.models.length} 个）</span>
          <div className="cli-models-bar-actions">
            {(engine === 'gemini' || engine === 'agy') && (
              <Tooltip content="向 Base URL 的 /v1beta/models 拉取可用模型">
                <button
                  type="button"
                  className="button-secondary pi-relay-lookup-btn cli-models-action-btn"
                  disabled={!relay.baseUrl.trim() || isFetching || isRemoteDisconnected}
                  onClick={onFetchGeminiModels}
                >
                  {isFetching ? <Loader2 size={12} className="spin" /> : <Download size={12} />}
                  {isFetching ? '拉取中…' : '拉取 /v1beta/models'}
                </button>
              </Tooltip>
            )}
            <Tooltip content={bulkMode ? '切换回逐条模型列表' : '切换为多行文本批量编辑模型 ID'}>
              <button
                type="button"
                className="button-secondary pi-relay-lookup-btn cli-models-action-btn"
                onClick={toggleBulkMode}
              >
                {bulkMode ? <List size={12} /> : <FileText size={12} />}
                {bulkMode ? '列表视图' : '批量编辑'}
              </button>
            </Tooltip>
            <Tooltip content="强制从 models.dev 刷新本地缓存（平时优先使用本地缓存，不实时请求）">
              <button
                type="button"
                className="button-secondary pi-relay-lookup-btn cli-models-action-btn"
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

        {bulkMode ? (
          <>
            <textarea
              className="field-textarea cli-models-textarea mono-input"
              rows={engine === 'agy' ? 5 : 4}
              placeholder={meta.modelsPlaceholder}
              value={bulkText}
              onChange={(e) => {
                const nextText = e.target.value
                setBulkText(nextText)
                const nextModels = parseCliRelayModelsText(nextText)
                onChangeModels(nextModels, preserveCliRelayModelMeta(nextModels, relay.modelMeta))
              }}
            />
            <span className="cli-field-hint">每行或英文逗号分隔一个模型 ID，自动去重并保留已有模型的显示名与上下文窗口。</span>
          </>
        ) : (
          <>
            {rows.length === 0 ? (
              <div className="cli-models-empty">{meta.modelsEmptyHint}</div>
            ) : (
              rows.map((row) => {
                const lookupToken = `${relay.id}:${row.rowId}`
                const isLookingUp = !!lookingUpModel[lookupToken]
                return (
                  <div className="pi-relay-model-item cli-relay-model-item" key={row.rowId}>
                    <div className="cli-relay-model-grid">
                      <label className="pi-relay-mini-field">
                        <span>模型 ID</span>
                        <input
                          id={`cli-model-id-${relay.id}-${row.rowId}`}
                          className="field-input mono-input"
                          aria-label="模型 ID"
                          value={row.id}
                          placeholder={meta.modelIdPlaceholder}
                          onChange={(e) => handleUpdateRow(row.rowId, { id: e.target.value })}
                          onPaste={(e) => handleModelIdPaste(row.rowId, e)}
                        />
                      </label>
                      <label className="pi-relay-mini-field">
                        <span>显示名</span>
                        <input
                          className="field-input"
                          aria-label="显示名"
                          value={row.name}
                          placeholder="可选，默认同 ID"
                          onChange={(e) => handleUpdateRow(row.rowId, { name: e.target.value })}
                        />
                      </label>
                      <label className="pi-relay-mini-field">
                        <span>上下文窗口</span>
                        <input
                          className="field-input mono-input"
                          aria-label="上下文窗口"
                          inputMode="numeric"
                          placeholder="留空自动识别"
                          value={row.contextWindow}
                          onChange={(e) =>
                            handleUpdateRow(row.rowId, {
                              contextWindow: e.target.value.replace(/[^\d]/g, ''),
                            })
                          }
                        />
                      </label>
                      <div className="pi-relay-model-side-actions">
                        <Tooltip content="从本地 models.dev 缓存填入显示名与上下文窗口（首次自动拉取）">
                          <button
                            type="button"
                            className="button-secondary pi-relay-lookup-btn"
                            disabled={!row.id.trim() || isLookingUp}
                            onClick={() => void handleLookupRow(row)}
                          >
                            {isLookingUp ? <Loader2 size={12} className="spin" /> : <Wand2 size={12} />}
                            {isLookingUp ? '查询中…' : '填入信息'}
                          </button>
                        </Tooltip>
                        <Tooltip content="删除模型">
                          <button
                            type="button"
                            className="remote-host-icon-btn is-danger pi-relay-model-del"
                            aria-label={`删除模型 ${row.id.trim() || ''}`.trim()}
                            onClick={() => handleRemoveRow(row.rowId)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </Tooltip>
                      </div>
                    </div>
                  </div>
                )
              })
            )}

            <button
              type="button"
              className="text-button pi-relay-add-model-btn"
              onClick={handleAddRow}
            >
              <Plus size={13} /> 添加模型
            </button>
          </>
        )}
      </div>
    </section>
  )
}

import { useEffect, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Bot, Check, ChevronDown, Code2, Eye, RefreshCw } from 'lucide-react'
import {
  encodeOfficialModelId,
  encodeRelayModelId,
  isCliRelayEngine,
  parseRoutedModelId,
} from '@shared/cli-relay'
import {
  ENABLED_ENGINES,
  engineNames,
  sampleModels,
  thinkingLevelLabels,
  type EngineId,
  type ThinkingLevel,
} from '@shared/types'
import type { ModelOption } from '@shared/events'
import { Tooltip } from './Tooltip'

const EFFORT_ID_RE = /^(.+)-(low|medium|high|xhigh)$/

const ALL_EFFORTS: ThinkingLevel[] = ['', 'low', 'medium', 'high', 'xhigh']

const THINKING_DESCRIPTIONS: Record<ThinkingLevel, string> = {
  '': '使用模型默认推理深度',
  low: '快速响应，轻度推理',
  medium: '均衡速度与推理质量',
  high: '深度分析复杂问题',
  xhigh: '最高推理预算，适合难题',
}

export function resolveModelOption(
  _engine: EngineId,
  model?: string,
  dynamicModels?: ModelOption[],
): ModelOption | undefined {
  if (!model?.trim() || !dynamicModels?.length) return undefined
  // 1. Exact ID match first (crucial when official:<id> and relay:<rid>:<id> coexist)
  const exact = dynamicModels.find((o) => o.id === model)
  if (exact) return exact

  const parsed = parseRoutedModelId(model)
  // 2. Effort-suffixed match preserving route scope
  const m = parsed.rawModelId.match(EFFORT_ID_RE)
  if (parsed.route === 'official') {
    const baseOfficial = m ? encodeOfficialModelId(m[1]) : encodeOfficialModelId(parsed.rawModelId)
    return dynamicModels.find((o) => o.id === baseOfficial)
  }
  if (parsed.route === 'relay' && parsed.relayId) {
    const baseRelay = m
      ? encodeRelayModelId(parsed.relayId, m[1])
      : encodeRelayModelId(parsed.relayId, parsed.rawModelId)
    return dynamicModels.find((o) => o.id === baseRelay)
  }

  // 3. Bare / legacy model ID: match first option in active-profile-first order
  const directModel = dynamicModels.find((o) => o.modelId === model)
  if (directModel) return directModel
  const viaMap = dynamicModels.find(
    (o) => o.effortModelMap && Object.values(o.effortModelMap).includes(model),
  )
  if (viaMap) return viaMap
  if (m) {
    return dynamicModels.find((o) => o.id === m[1] || o.modelId === m[1])
  }
  return undefined
}

export function getSupportedEfforts(
  engine: EngineId,
  model?: string,
  dynamicModels?: ModelOption[],
): ThinkingLevel[] {
  if (!model?.trim() || engine === 'gemini') return []
  const option = resolveModelOption(engine, model, dynamicModels)
  if (option?.supportedEfforts) {
    return option.supportedEfforts.length > 0 ? ['', ...option.supportedEfforts] : []
  }
  if (option && option.reasoning === false) {
    return []
  }
  if (engine === 'agy' && /orchestrator/i.test(model)) {
    return []
  }
  return ALL_EFFORTS
}

export function displayModel(engine: EngineId, model?: string, dynamicModels?: ModelOption[]): string {
  const dynamic = resolveModelOption(engine, model, dynamicModels)
  if (dynamic) {
    const showBadge =
      isCliRelayEngine(engine) &&
      dynamic.provider &&
      dynamic.provider !== engine &&
      new Set((dynamicModels ?? []).map((m) => m.provider).filter(Boolean)).size > 1
    return showBadge ? `${dynamic.label} · ${dynamic.provider}` : dynamic.label
  }
  // Pi's managed provider UUID is for routing, not display. Keep the full ID for selection.
  const raw = engine === 'pi'
    ? (model?.trim() ?? '').replace(/^botchat-[a-f0-9-]{36}:/i, '')
    : parseRoutedModelId(model).rawModelId
  const list = sampleModels[engine] ?? []
  const exact = list.find((o) => o.id === raw)
  if (exact) return exact.label
  if (raw) {
    const m = raw.match(EFFORT_ID_RE)
    if (m) {
      const baseSample = list.find((o) => o.id === m[1])
      if (baseSample) return baseSample.label
    }
  }
  return raw || '未选模型'
}

export function isMicuBrand(info: { id?: string; name?: string; baseUrl?: string }): boolean {
  const hay = `${info.id ?? ''} ${info.name ?? ''} ${info.baseUrl ?? ''}`.toLowerCase()
  return hay.includes('micu') || hay.includes('米醋')
}

export function RelayBrandIcon({
  id,
  name,
  baseUrl,
  size = 14,
  fallback,
}: {
  id?: string
  name?: string
  baseUrl?: string
  size?: number
  fallback?: React.ReactNode
}) {
  if (isMicuBrand({ id, name, baseUrl })) {
    return (
      <img
        className="relay-brand-logo"
        src="./micu-logo.png"
        alt=""
        style={{ width: size, height: size }}
      />
    )
  }
  return <>{fallback ?? null}</>
}

export function EngineIcon({ engine }: { engine: EngineId }) {
  if (engine === 'pi') {
    return <img className="engine-logo engine-pi" src="./pi-logo.svg" alt="" />
  }
  if (engine === 'agy') {
    return <img className="engine-logo engine-agy" src="./antigravity-logo.svg" alt="" />
  }
  if (engine === 'claude-code') {
    return <img className="engine-logo engine-claude" src="./claude-logo.svg" alt="" />
  }
  if (engine === 'codex') {
    return <img className="engine-logo engine-codex" src="./codex-logo.svg" alt="" />
  }
  if (engine === 'gemini') {
    return <img className="engine-logo engine-gemini" src="./gemini-logo.svg" alt="" />
  }
  return <Bot size={16} />
}

export function EffortBars({ level }: { level: ThinkingLevel }) {
  const filled =
    level === 'low' ? 1 : level === 'medium' ? 2 : level === 'high' ? 3 : level === 'xhigh' ? 4 : 0
  const heights = [3.5, 5.5, 7.8, 10]
  return (
    <svg className={`effort-bars is-${level || 'default'}`} width="13" height="13" viewBox="0 0 14 14" aria-hidden="true">
      {heights.map((h, i) => {
        const active = filled === 0 ? i < 2 : i < filled
        return (
          <rect
            key={i}
            x={1.5 + i * 3.1}
            y={12 - h}
            width="2"
            height={h}
            rx="1"
            className={active ? 'bar-active' : 'bar-muted'}
          />
        )
      })}
    </svg>
  )
}

/** 非默认思考等级的简短标签；默认等级或当前模型不支持时返回空串。 */
export function customThinkingLabel(
  engine: EngineId,
  model: string | undefined,
  thinkingLevel: ThinkingLevel | undefined,
  dynamicModels?: ModelOption[],
): string {
  if (!thinkingLevel) return ''
  return getSupportedEfforts(engine, model, dynamicModels).includes(thinkingLevel)
    ? thinkingLevelLabels[thinkingLevel]
    : ''
}

export function ThinkingLevelPicker({
  engine,
  model,
  thinkingLevel = '',
  dynamicModels,
  onChange,
}: {
  engine: EngineId
  model?: string
  thinkingLevel?: ThinkingLevel
  dynamicModels?: ModelOption[]
  onChange: (level: ThinkingLevel) => void
}) {
  const [open, setOpen] = useState(false)
  const supported = getSupportedEfforts(engine, model, dynamicModels)
  if (supported.length === 0) return null

  const activeLevel: ThinkingLevel = supported.includes(thinkingLevel) ? thinkingLevel : ''

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tooltip content={`思考等级：${thinkingLevelLabels[activeLevel]}`}>
        <Popover.Trigger asChild>
          <button
            type="button"
            className={`composer-effort ${activeLevel ? 'is-custom' : ''}`}
            aria-label="选择思考等级"
          >
            <EffortBars level={activeLevel} />
            <span>{thinkingLevelLabels[activeLevel]}</span>
            <ChevronDown size={12} />
          </button>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content className="effort-popover" align="end" side="top" sideOffset={10}>
          <div className="effort-popover-head">
            <strong>思考等级</strong>
            <span>{displayModel(engine, model, dynamicModels)}</span>
          </div>
          <div className="effort-popover-list" role="radiogroup" aria-label="思考等级">
            {supported.map((lvl) => {
              const selected = activeLevel === lvl
              return (
                <button
                  key={lvl || 'default'}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`effort-option ${selected ? 'selected' : ''}`}
                  onClick={() => {
                    onChange(lvl)
                    setOpen(false)
                  }}
                >
                  <span className="effort-option-icon">
                    <EffortBars level={lvl} />
                  </span>
                  <span className="effort-option-text">
                    <strong>{thinkingLevelLabels[lvl]}</strong>
                    <small>{THINKING_DESCRIPTIONS[lvl]}</small>
                  </span>
                  {selected && <Check size={14} className="runtime-selected" />}
                </button>
              )
            })}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

export function MarkdownEditor({
  id,
  label,
  value,
  onChange,
}: {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
}) {
  const [mode, setMode] = useState<'source' | 'preview'>('preview')
  return (
    <section className="markdown-field">
      <div className="markdown-heading">
        <label className="field-label" htmlFor={id}>
          {label}
        </label>
        <div className="markdown-modes" role="group" aria-label={`${label} 视图`}>
          <Tooltip content="预览"><button
            type="button"
            className={mode === 'preview' ? 'selected-tool' : ''}
            aria-label={`${label} 预览`}
            aria-pressed={mode === 'preview'}
            onClick={() => setMode('preview')}
          >
            <Eye size={17} />
          </button></Tooltip>
          <Tooltip content="源码"><button
            type="button"
            className={mode === 'source' ? 'selected-tool' : ''}
            aria-label={`${label} 源码`}
            aria-pressed={mode === 'source'}
            onClick={() => setMode('source')}
          >
            <Code2 size={17} />
          </button></Tooltip>
        </div>
      </div>
      {mode === 'source' ? (
        <textarea id={id} className="field-textarea" value={value} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <div className="markdown-preview" aria-label={`${label} 内容`}>
          {value.trim() ? (
            <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{value}</ReactMarkdown>
          ) : (
            <span className="markdown-empty">暂无内容</span>
          )}
        </div>
      )}
    </section>
  )
}

export function ModelFields({
  prefix,
  engine,
  model,
  thinkingLevel = '',
  availableEngines,
  dynamicModels,
  onEngine,
  onModel,
  onThinkingLevel,
  onRefreshModels,
  onSelectDone,
}: {
  prefix: string
  engine: EngineId
  model: string
  thinkingLevel?: ThinkingLevel
  availableEngines?: EngineId[]
  dynamicModels?: ModelOption[]
  onEngine: (engine: EngineId) => void
  onModel: (model: string) => void
  onThinkingLevel?: (level: ThinkingLevel) => void
  onRefreshModels?: (engine: EngineId) => Promise<void>
  onSelectDone?: () => void
}) {
  const [customEditing, setCustomEditing] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [sourceFilter, setSourceFilter] = useState<string>('all')

  useEffect(() => {
    setSourceFilter('all')
    // Also re-detect when nothing is available: an earlier probe may have run before the host connected.
    const nothingDetected = !availableEngines || availableEngines.length === 0
    if (onRefreshModels && (nothingDetected || !dynamicModels || dynamicModels.length === 0)) {
      setRefreshing(true)
      void onRefreshModels(engine).catch(() => {}).finally(() => setRefreshing(false))
    }
  }, [engine])

  const detected = availableEngines ?? []
  const visibleEngines: EngineId[] = ENABLED_ENGINES
  const engineAvailable = visibleEngines.includes(engine) && detected.includes(engine)

  const allOptions: { id: string; label: string; sub?: string; supportedEfforts?: ThinkingLevel[] }[] =
    dynamicModels && dynamicModels.length > 0
      ? dynamicModels.map((m) => ({
          id: m.id,
          label: m.label,
          sub: m.provider && m.provider !== engine ? m.provider : undefined,
          supportedEfforts: m.supportedEfforts,
        }))
      : engine === 'agy'
        ? []
        : (sampleModels[engine] ?? []).map((m) => ({ id: m.id, label: m.label }))

  const cliRelaySources: { key: string; label: string }[] = []
  if (isCliRelayEngine(engine) && dynamicModels && dynamicModels.length > 0) {
    const seenSources = new Set<string>()
    for (const m of dynamicModels) {
      const parsed = parseRoutedModelId(m.id)
      const key =
        parsed.route === 'official'
          ? 'official'
          : parsed.route === 'relay' && parsed.relayId
            ? `relay:${parsed.relayId}`
            : ''
      if (!key || seenSources.has(key)) continue
      seenSources.add(key)
      cliRelaySources.push({ key, label: m.provider || (key === 'official' ? '官方' : key) })
    }
  }
  const hasMultipleSources = cliRelaySources.length > 1
  const options =
    hasMultipleSources && sourceFilter !== 'all'
      ? allOptions.filter((o) => {
          const parsed = parseRoutedModelId(o.id)
          const key =
            parsed.route === 'official'
              ? 'official'
              : parsed.route === 'relay' && parsed.relayId
                ? `relay:${parsed.relayId}`
                : ''
          return key === sourceFilter
        })
      : allOptions

  const matchedOption = resolveModelOption(engine, model, dynamicModels)
  const activeOptionId = matchedOption?.id ?? model
  const custom = customEditing || (Boolean(model) && !allOptions.some((o) => o.id === activeOptionId))
  const supportedEfforts = getSupportedEfforts(engine, model, dynamicModels)
  const activeEffort: ThinkingLevel = supportedEfforts.includes(thinkingLevel) ? thinkingLevel : ''

  const parsedCustom = parseRoutedModelId(model)
  const customRouteKey =
    parsedCustom.route === 'official'
      ? 'official'
      : parsedCustom.route === 'relay' && parsedCustom.relayId
        ? `relay:${parsedCustom.relayId}`
        : 'inherit'

  const encodeCustomWithRoute = (routeKey: string, rawId: string): string => {
    const trimmed = rawId.trim()
    if (!trimmed) return ''
    if (routeKey === 'official') return encodeOfficialModelId(trimmed)
    if (routeKey.startsWith('relay:')) return encodeRelayModelId(routeKey.slice(6), trimmed)
    return trimmed
  }

  return (
    <div className="model-picker">
      <div className="model-picker-top">
        <div className="model-adapter-tabs" role="tablist" aria-label="适配器">
          {visibleEngines.map((id) => {
            const installed = detected.includes(id)
            const active = installed && engine === id
            const name = engineNames[id] ?? id
            return (
              <Tooltip key={id} content={name} description={installed ? undefined : '当前主机未安装，不可用'}><button
                type="button"
                role="tab"
                disabled={!installed}
                aria-selected={active}
                aria-disabled={!installed}
                aria-label={installed ? name : `${name}（未安装）`}
                className={`model-adapter-tab ${active ? 'active' : ''} ${!installed ? 'is-missing' : ''}`}
                onClick={() => {
                  if (!installed) return
                  if (engine !== id) {
                    onEngine(id)
                    setCustomEditing(false)
                  }
                }}
              >
                <EngineIcon engine={id} />
              </button></Tooltip>
            )
          })}
        </div>
        <Tooltip content={engineNames[engine] ?? engine}><span className="model-active-engine-name" >
          {engineAvailable ? (engineNames[engine] ?? engine) : '未检测到可用适配器'}
        </span></Tooltip>
        {onRefreshModels && (
          <Tooltip content={engineAvailable ? '刷新可用模型' : '重新检测适配器'}><button
            type="button"
            className="runtime-refresh-btn"
            disabled={refreshing}
            onClick={() => {
              setRefreshing(true)
              void onRefreshModels(engine).catch(() => {}).finally(() => setRefreshing(false))
            }}
          >
            <RefreshCw size={12} className={refreshing ? 'spin-icon' : ''} />
          </button></Tooltip>
        )}
      </div>

      {!engineAvailable ? (
        <p className="detail-empty-hint" style={{ padding: '10px 6px', margin: 0 }}>
          {detected.length === 0
            ? '未检测到任何可用适配器（远程主机可能尚未连接），请点击右上角刷新图标重新检测。'
            : `原适配器「${engineNames[engine] ?? engine}」当前不可用，请点击上方图标切换。`}
        </p>
      ) : (
        <>
          {hasMultipleSources && (
            <div className="model-source-filter" role="tablist" aria-label="模型来源筛选">
              <button
                type="button"
                role="tab"
                aria-selected={sourceFilter === 'all'}
                className={`model-source-pill ${sourceFilter === 'all' ? 'active' : ''}`}
                onClick={() => setSourceFilter('all')}
              >
                全部
              </button>
              {cliRelaySources.map((src) => (
                <button
                  key={src.key}
                  type="button"
                  role="tab"
                  aria-selected={sourceFilter === src.key}
                  className={`model-source-pill ${sourceFilter === src.key ? 'active' : ''}`}
                  onClick={() => setSourceFilter(src.key)}
                >
                  <RelayBrandIcon id={src.key} name={src.label} size={12} />
                  <span>{src.label}</span>
                </button>
              ))}
            </div>
          )}
          <div className="model-option-list" role="listbox" aria-label="模型列表">
            {engine === 'agy' && options.length === 0 && (
              <p className="model-list-empty" role="status">
                {refreshing ? '正在获取模型…' : '未能获取模型，请刷新或检查 CLI 登录与配置'}
              </p>
            )}
            {options.map((option) => {
              const selected = activeOptionId === option.id && !customEditing
              return (
                <button
                  type="button"
                  role="option"
                  aria-selected={selected}
                  key={option.id}
                  className={`model-option-row ${selected ? 'selected' : ''}`}
                  onClick={() => {
                    onModel(option.id)
                    if (onThinkingLevel && thinkingLevel) {
                      const nextEfforts = getSupportedEfforts(engine, option.id, dynamicModels)
                      if (!nextEfforts.includes(thinkingLevel)) {
                        onThinkingLevel('')
                      }
                    }
                    setCustomEditing(false)
                    onSelectDone?.()
                  }}
                >
                  <span className="model-option-name">{option.label}</span>
                  {option.sub && (
                    isMicuBrand({ id: option.id, name: option.sub }) ? (
                      <Tooltip content={option.sub}><span
                        className="model-option-provider is-icon-only"
                        aria-label={option.sub}
                      >
                        <RelayBrandIcon id={option.id} name={option.sub} size={15} />
                      </span></Tooltip>
                    ) : (
                      <span className="model-option-provider">{option.sub}</span>
                    )
                  )}
                  {selected && <Check size={14} className="runtime-selected" />}
                </button>
              )
            })}
          </div>

          {onThinkingLevel && supportedEfforts.length > 0 && (
            <div className="model-effort-section">
              <div className="model-effort-head">
                <EffortBars level={activeEffort} />
                <span>思考等级</span>
              </div>
              <div className="model-effort-segment" role="radiogroup" aria-label="思考等级">
                {supportedEfforts.map((lvl) => {
                  const selected = activeEffort === lvl
                  return (
                    <button
                      key={lvl || 'default'}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={selected ? 'active' : ''}
                      onClick={() => onThinkingLevel(lvl)}
                    >
                      {thinkingLevelLabels[lvl]}
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          <div className="model-picker-foot">
            {custom ? (
              <div className="model-custom-row">
                {cliRelaySources.length > 0 && (
                  <select
                    aria-label="自定义模型来源"
                    className="field-input model-custom-source"
                    value={customRouteKey}
                    onChange={(e) => onModel(encodeCustomWithRoute(e.target.value, parsedCustom.rawModelId))}
                  >
                    <option value="inherit">默认</option>
                    {cliRelaySources.map((src) => (
                      <option key={src.key} value={src.key}>
                        {src.label}
                      </option>
                    ))}
                  </select>
                )}
                <input
                  id={`${prefix}-custom`}
                  aria-label="自定义模型 ID"
                  className="field-input model-custom-input"
                  placeholder="输入自定义模型 ID，回车确认"
                  value={cliRelaySources.length > 0 ? parsedCustom.rawModelId : model}
                  autoFocus
                  onChange={(e) =>
                    onModel(
                      cliRelaySources.length > 0
                        ? encodeCustomWithRoute(customRouteKey, e.target.value)
                        : e.target.value,
                    )
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && parsedCustom.rawModelId.trim()) {
                      setCustomEditing(false)
                      onSelectDone?.()
                    }
                  }}
                />
              </div>
            ) : (
              <button
                type="button"
                className="model-custom-trigger"
                onClick={() => setCustomEditing(true)}
              >
                自定义模型 ID…
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )
}

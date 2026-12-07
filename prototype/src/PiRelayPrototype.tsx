import { useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Check, ChevronDown, ChevronRight, Eye, EyeOff, Plus, Trash2, X } from 'lucide-react'

type Model = { id: string; modelId: string; contextWindow: string; maxTokens: string; reasoning: boolean; source: string }
type KeyGroup = { id: string; label: string; secret: string; models: Model[] }
let nextId = 0
const newId = () => `relay-item-${++nextId}`
const blankModel = (): Model => ({ id: newId(), modelId: '', contextWindow: '', maxTokens: '', reasoning: false, source: '' })
// Demo data only: mirrors the *interaction* of pi-web's models.dev fill, not a fetched catalog.
const sampleCatalog: Record<string, { contextWindow: string; maxTokens: string; reasoning: boolean }> = {
  'deepseek-chat': { contextWindow: '128000', maxTokens: '8192', reasoning: false },
  'gpt-4o': { contextWindow: '128000', maxTokens: '16384', reasoning: false },
}

/** UI prototype only: no Pi writes, credential persistence, model requests or live catalog access. */
type TargetHost = { id: string; name: string; kind: 'local' | 'remote'; status: 'connected' | 'disconnected' | 'connecting' }
export function PiRelayPrototype({ hosts, activeHostId, open, onOpenChange }: { hosts: TargetHost[]; activeHostId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [targetHostId, setTargetHostId] = useState(activeHostId)
  const [phase, setPhase] = useState<'edit' | 'review' | 'result'>('edit')
  const [confirmedOverwrite, setConfirmedOverwrite] = useState(false)
  const [name, setName] = useState('我的中转站')
  const [url, setUrl] = useState('https://api.example.com/v1')
  const [api, setApi] = useState('openai-completions')
  const [groups, setGroups] = useState<KeyGroup[]>([
    { id: 'key-1', label: 'Key A', secret: '', models: [{ ...blankModel(), modelId: 'deepseek-chat' }] },
    { id: 'key-2', label: 'Key B', secret: '', models: [{ ...blankModel(), modelId: 'gpt-4o' }] },
  ])
  const [showKeys, setShowKeys] = useState(false)
  const [activeKeyId, setActiveKeyId] = useState('')
  const [advancedIds, setAdvancedIds] = useState<string[]>([])
  const [notice, setNotice] = useState('')
  const targetHost = hosts.find(h => h.id === targetHostId)
  useEffect(() => { if (open) { setTargetHostId(activeHostId); setPhase('edit'); setConfirmedOverwrite(false); setNotice('') } }, [open, activeHostId])
  const allModels = groups.flatMap(group => group.models)
  const ids = allModels.map(model => model.modelId.trim())
  const validLimit = (value: string) => !value.trim() || (/^[1-9]\d*$/.test(value.trim()) && Number.isSafeInteger(Number(value)))
  const error = !name.trim() ? '填写中转站名称' : !/^https?:\/\/[^\s/]+(?:\/[^\s]*)?$/i.test(url.trim()) ? '填写有效的 Base URL' : !groups.length ? '至少添加一把 Key' : groups.some(group => !group.label.trim()) || new Set(groups.map(group => group.label.trim())).size !== groups.length ? 'Key 名称不能为空或重复' : groups.some(group => !group.models.length) ? '每把 Key 至少添加一个模型' : ids.some(id => !id) ? '模型 ID 不能为空' : groups.some(group => new Set(group.models.map(m => m.modelId.trim())).size !== group.models.length) ? '同一把 Key 下不能重复添加模型' : allModels.some(m => !validLimit(m.contextWindow) || !validLimit(m.maxTokens)) ? '模型参数须为正整数' : allModels.some(m => m.contextWindow && m.maxTokens && Number(m.maxTokens) > Number(m.contextWindow)) ? '最大输出不能超过上下文窗口' : ''
  function updateGroup(id: string, patch: Partial<KeyGroup>) { setGroups(items => items.map(group => group.id === id ? { ...group, ...patch } : group)); setNotice('') }
  function updateModel(groupId: string, modelId: string, patch: Partial<Model>) { setGroups(items => items.map(group => group.id === groupId ? { ...group, models: group.models.map(model => model.id === modelId ? { ...model, ...patch, ...(patch.modelId !== undefined ? { source: '' } : {}) } : model) } : group)); setNotice('') }
  function fillModel(groupId: string, model: Model) {
    const preset = sampleCatalog[model.modelId.trim().toLowerCase()]
    if (!preset) { setNotice('演示目录未收录该 ID；正式版需查询 models.dev，核对匹配结果后再填入。'); return }
    updateModel(groupId, model.id, { contextWindow: model.contextWindow || preset.contextWindow, maxTokens: model.maxTokens || preset.maxTokens, reasoning: model.reasoning || preset.reasoning, source: '演示数据 · 非实时 models.dev' })
    setAdvancedIds(items => items.includes(model.id) ? items : [...items, model.id])
    setNotice(`已补充 ${model.modelId} 的空白参数（演示数据）；请核对，已有填写未覆盖。`)
  }
  return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal><Dialog.Overlay className="dialog-overlay"/><Dialog.Content className="dialog relay-dialog" aria-describedby="relay-description">
    <div className="dialog-head"><div><Dialog.Title>适配器设置</Dialog.Title><Dialog.Description id="relay-description">选择目标主机，配置并应用适配器。目前仅支持 Pi。</Dialog.Description></div><Dialog.Close className="icon-btn" aria-label="关闭适配器设置"><X size={18}/></Dialog.Close></div>
    <div className="relay-layout">
      <aside className="relay-hosts" aria-label="目标主机"><div className="relay-hosts-title">主机 <small>{hosts.length}</small></div><div className="relay-host-list">{hosts.map(host => <button key={host.id} type="button" className={`relay-host-item ${targetHostId === host.id ? 'is-selected' : ''}`} aria-current={targetHostId === host.id ? 'true' : undefined} onClick={() => { setTargetHostId(host.id); setConfirmedOverwrite(false); if (phase === 'result') setPhase('edit'); setNotice('') }}><span className="relay-host-icon">{host.kind === 'local' ? '本' : '远'}</span><span className="relay-host-meta"><strong>{host.name}</strong><small>{host.kind === 'local' ? '本机 · 已就绪' : `远程 SSH · ${host.status === 'connected' ? '已连接' : host.status === 'connecting' ? '连接中' : '未连接'}`}</small></span></button>)}</div><p>选择要应用配置的主机</p></aside>
      <div className="relay-panel"><div className="relay-panel-head"><strong>适配器</strong><span>应用目标 · {targetHost?.name ?? '未选择主机'}</span></div><div className="relay-adapter-selector" aria-label="适配器列表"><span className="relay-adapter-selected" aria-current="true"><span className="relay-adapter-logo"><img src="/pi-logo.svg" alt=""/></span><span>Pi</span><small>可配置</small></span><span className="relay-adapter-coming">其他适配器后续接入</span></div><div className="relay-body">
    {phase === 'edit' ? <>
    <section className="relay-form-section"><div className="relay-section-head"><div><strong>连接信息</strong></div></div>
      <div className="relay-grid"><label className="field-label">名称<input className="field-input" value={name} onChange={e => { setName(e.target.value); setNotice('') }} placeholder="例如：我的中转站"/></label><label className="field-label">API 协议<select className="field-input" value={api} onChange={e => { setApi(e.target.value); setNotice('') }}><option value="openai-completions">OpenAI Completions</option><option value="openai-responses">OpenAI Responses</option><option value="anthropic-messages">Anthropic Messages</option></select></label></div>
      <label className="field-label relay-url">Base URL<input className="field-input" type="url" value={url} onChange={e => { setUrl(e.target.value); setNotice('') }} placeholder="https://api.example.com/v1"/></label>
    </section>
    <section className="relay-section"><div className="relay-section-head"><div><strong>密钥与模型</strong><small>每把 Key 配置自己的可用模型</small></div><button className="button-secondary" type="button" onClick={() => { const id = newId(); setGroups(items => [...items, { id, label: '', secret: '', models: [blankModel()] }]); setActiveKeyId(id); setNotice('') }}><Plus size={14}/>添加 Key</button></div>
      {groups.map((group, groupIndex) => <div className={`relay-key-card ${activeKeyId === group.id ? 'is-active' : ''}`} key={group.id}><button type="button" className="relay-key-trigger" aria-expanded={activeKeyId === group.id} onClick={() => setActiveKeyId(activeKeyId === group.id ? '' : group.id)}><span className="relay-key-avatar">{groupIndex + 1}</span><span className="relay-key-summary"><strong>{group.label.trim() || `未命名 Key ${groupIndex + 1}`}</strong><small>{group.models.map(m => m.modelId.trim() || '未命名模型').join('、')} · {group.secret ? '已填写密钥' : '未填写密钥'}</small></span>{activeKeyId === group.id ? <ChevronDown size={15}/> : <ChevronRight size={15}/>}</button>{activeKeyId === group.id && <div className="relay-key-detail"><div className="relay-key-row"><input className="field-input" aria-label={`Key ${groupIndex + 1} 名称`} placeholder="Key 名称" value={group.label} onChange={e => updateGroup(group.id, { label: e.target.value })}/><input className="field-input" aria-label={`Key ${groupIndex + 1} 密钥`} placeholder="Key 密钥（演示请勿输入真实值）" autoComplete="off" type={showKeys ? 'text' : 'password'} value={group.secret} onChange={e => updateGroup(group.id, { secret: e.target.value })}/><button type="button" className="icon-btn" aria-label={`删除 Key ${groupIndex + 1}`} onClick={() => { setGroups(items => items.filter(item => item.id !== group.id)); if (activeKeyId === group.id) setActiveKeyId(groups.find(item => item.id !== group.id)?.id ?? ''); setNotice('') }}><Trash2 size={15}/></button></div>
        <div className="relay-key-model-head"><span>可用模型 · {group.models.length}</span><button type="button" className="text-button" onClick={() => updateGroup(group.id, { models: [...group.models, blankModel()] })}><Plus size={13}/>添加模型</button></div>
        {group.models.map((model, modelIndex) => <div className="relay-model-card" key={model.id}><div className="relay-model-row"><input className="field-input" aria-label={`${group.label || `Key ${groupIndex + 1}`} 的模型 ${modelIndex + 1} ID`} placeholder="模型 ID，例如 deepseek-chat" value={model.modelId} onChange={e => updateModel(group.id, model.id, { modelId: e.target.value })}/><button type="button" className="text-button relay-fill" onClick={() => fillModel(group.id, model)} disabled={!model.modelId.trim()} title="仅演示数据，不查询 models.dev">补全参数*</button><button type="button" className="icon-btn" aria-label={`删除 ${group.label || `Key ${groupIndex + 1}`} 的模型 ${modelIndex + 1}`} onClick={() => updateGroup(group.id, { models: group.models.filter(item => item.id !== model.id) })}><Trash2 size={15}/></button></div><button type="button" className="text-button relay-advanced-toggle" aria-expanded={advancedIds.includes(model.id)} onClick={() => setAdvancedIds(items => items.includes(model.id) ? items.filter(id => id !== model.id) : [...items, model.id])}>{advancedIds.includes(model.id) ? <ChevronDown size={13}/> : <ChevronRight size={13}/>} 模型参数（可选）{model.source ? ' · 已补全' : ''}</button>{advancedIds.includes(model.id) && <div className="relay-grid relay-model-advanced"><label className="field-label">上下文窗口（tokens）<input className="field-input" inputMode="numeric" value={model.contextWindow} onChange={e => updateModel(group.id, model.id, { contextWindow: e.target.value })} placeholder="例如 128000"/></label><label className="field-label">最大输出（tokens）<input className="field-input" inputMode="numeric" value={model.maxTokens} onChange={e => updateModel(group.id, model.id, { maxTokens: e.target.value })} placeholder="例如 8192"/></label><label className="relay-enabled"><input type="checkbox" checked={model.reasoning} onChange={e => updateModel(group.id, model.id, { reasoning: e.target.checked })}/>支持推理</label><small>{model.source || '留空不代表已确认默认值。'} · 实际能力以中转站为准。</small></div>}</div>)}
      <button type="button" className="text-button relay-reveal" onClick={() => setShowKeys(v => !v)}>{showKeys ? <EyeOff size={14}/> : <Eye size={14}/>} {showKeys ? '隐藏密钥' : '显示密钥'}</button>
      </div>}</div>)}
      <small className="relay-demo-hint">* models.dev 补全仅使用本地示例；正式版须核对模型匹配，不覆盖已填写参数。</small>
    </section>
    <p className="relay-footnote">演示界面，请勿输入真实 Key。Pi 每个 Provider 仅使用一把 Key；正式版按 Key 建独立 Provider 或由网关路由。</p>
    </> : phase === 'review' ? <div className="relay-review">
      <div className="relay-review-head"><strong>确认应用到主机</strong><span>预览 · 尚未执行</span></div>
      <p className="relay-review-target">目标：<strong>{targetHost?.name ?? '未选择主机'}</strong> · 可在左侧切换主机</p>
      <div className="relay-review-list">
        <div><span>将覆盖</span><strong>目标主机的 Pi models.json 整份配置（包括原有 Provider）</strong></div>
        <div><span>写入内容</span><strong>{name.trim()} · {groups.length} 把 Key 对应 {groups.length} 个 Provider · {allModels.length} 个模型项</strong></div>
        <div><span>写入之前</span><strong>先将目标原配置备份到 BotChat 本地数据目录</strong></div>
        <div><span>备份失败</span><strong>停止写入，不覆盖；写入后校验，失败可恢复</strong></div>
      </div>
      {targetHost?.kind === 'remote' && targetHost.status !== 'connected' && <p className="relay-review-warning">该远程主机未连接：可以查看预览，不能应用。</p>}
      <label className="relay-confirm"><input type="checkbox" checked={confirmedOverwrite} onChange={e => setConfirmedOverwrite(e.target.checked)}/><span>我了解这会覆盖 <strong>{targetHost?.name ?? '目标主机'}</strong> 现有的 Pi 模型配置</span></label>
      <p className="relay-footnote">仅演示流程：尚未读取文件，不能展示真实差异；正式版须在实际备份成功后才允许覆盖。</p>
    </div> : <div className="relay-result"><Check size={20}/><strong>应用流程演示完成</strong><p>未备份、未覆盖目标主机，也未写入 Pi 配置。正式版需先备份并校验成功后才能显示“应用成功”。</p></div>}
    </div>
    {(notice || (phase === 'edit' && error)) && <div className="relay-feedback" role="status">{notice || `待完善：${error}`}</div>}
    <div className="dialog-actions">{phase === 'edit' ? <><Dialog.Close asChild><button type="button" className="button-secondary">取消</button></Dialog.Close><button type="button" className="button-primary" disabled={!!error} onClick={() => { setNotice(''); setPhase('review') }}>预览应用 <ChevronRight size={15}/></button></> : phase === 'review' ? <><button type="button" className="button-secondary" onClick={() => { setPhase('edit'); setNotice('') }}>返回编辑</button><button type="button" className="button-primary" disabled={!confirmedOverwrite || !targetHost || (targetHost.kind === 'remote' && targetHost.status !== 'connected')} onClick={() => { setPhase('result'); setNotice('') }}>确认应用（原型演示） <Check size={15}/></button></> : <Dialog.Close asChild><button type="button" className="button-primary">完成</button></Dialog.Close>}</div></div></div>
  </Dialog.Content></Dialog.Portal></Dialog.Root>
}

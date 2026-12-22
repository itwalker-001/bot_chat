import { useEffect, useRef, useState } from 'react'
import {
  Camera,
  Check,
  ChevronDown,
  Laptop,
  Pencil,
  Plug,
  Plus,
  RotateCcw,
  Server,
  Trash2,
} from 'lucide-react'
import type { HostConfig } from '@shared/types'
import { Tooltip } from './Tooltip'

export function pathBasename(input: string): string {
  const cleaned = input.trim().replace(/[\\/]+$/, '')
  if (!cleaned) return ''
  const parts = cleaned.split(/[\\/]/)
  return parts[parts.length - 1] ?? ''
}

function computeInitials(name: string): string {
  const cleaned = name.trim().replace(/\s+/g, '')
  return Array.from(cleaned).slice(0, 2).join('').toUpperCase() || 'P'
}

function readLogoAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.onload = () => {
      const rawUrl = String(reader.result ?? '')
      if (!rawUrl || file.type === 'image/svg+xml') {
        resolve(rawUrl)
        return
      }
      const img = new Image()
      img.onload = () => {
        const maxDim = 160
        const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1))
        const w = Math.max(1, Math.round(img.width * scale))
        const h = Math.max(1, Math.round(img.height * scale))
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          resolve(rawUrl)
          return
        }
        ctx.drawImage(img, 0, 0, w, h)
        resolve(canvas.toDataURL('image/png'))
      }
      img.onerror = () => resolve(rawUrl)
      img.src = rawUrl
    }
    reader.readAsDataURL(file)
  })
}

export function ProjectAvatarInput({
  name,
  logo,
  onChangeLogo,
}: {
  name: string
  logo: string
  onChangeLogo: (next: string) => void
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const initials = computeInitials(name)

  const handleFile = async (file?: File) => {
    if (!file) return
    try {
      const dataUrl = await readLogoAsDataUrl(file)
      if (dataUrl) onChangeLogo(dataUrl)
    } catch {
      // ignore invalid image
    }
  }

  return (
    <div className="project-avatar-field">
      <Tooltip content="点击上传项目头像"><button
        type="button"
        className={`project-avatar-trigger ${logo ? 'has-logo' : ''}`}
        aria-label="上传项目头像"
        onClick={() => fileRef.current?.click()}
      >
        {logo ? <img src={logo} alt="" /> : <span>{initials}</span>}
        <span className="project-avatar-overlay">
          <Camera size={14} />
        </span>
      </button></Tooltip>
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/svg+xml"
        style={{ display: 'none' }}
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          void handleFile(file)
        }}
      />
      {logo && (
        <Tooltip content="恢复文字头像"><button
          type="button"
          className="project-avatar-reset"
          onClick={() => onChangeLogo('')}
        >
          <RotateCcw size={10} /> 恢复默认
        </button></Tooltip>
      )}
    </div>
  )
}

export function ProjectHostPicker({
  hosts,
  hostId,
  initialHostId,
  locked = false,
  onHostId,
  onAddRemoteHost,
  onEditRemoteHost,
  onRemoveRemoteHost,
  onConnectHost,
}: {
  hosts: HostConfig[]
  hostId: string
  initialHostId?: string
  locked?: boolean
  onHostId: (next: string) => void
  onAddRemoteHost: () => void
  onEditRemoteHost: (host: HostConfig) => void
  onRemoveRemoteHost: (host: HostConfig) => void
  onConnectHost: (hostId: string) => Promise<void>
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const selected = hosts.find((h) => h.id === hostId) ?? hosts.find((h) => h.id === 'local') ?? hosts[0]
  const hostChanged = locked && initialHostId !== undefined && hostId !== initialHostId

  useEffect(() => {
    if (!menuOpen) return
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [menuOpen])

  return (
    <div className="project-host-picker" ref={wrapRef}>
      <div className="project-host-card">
        <div className="project-host-card-main">
          <span className={`host-live-dot ${selected?.status ?? 'connected'}`} />
          <div className="project-host-card-info">
            <span className="project-host-card-name">
              {selected?.kind === 'remote' ? <Server size={12} /> : <Laptop size={12} />}
              <strong>{selected?.kind === 'local' ? '本机' : selected?.name}</strong>
              <span className="project-host-card-state">
                {selected?.kind === 'local'
                  ? '本地文件系统'
                  : selected?.status === 'connected'
                    ? '已连接'
                    : selected?.status === 'connecting'
                      ? '连接中…'
                      : '未连接'}
              </span>
            </span>
            {selected?.kind === 'remote' && selected.address && (
              <span className="project-host-addr">{selected.address}</span>
            )}
          </div>
        </div>

        <div className="project-host-row-actions">
          {selected?.kind === 'remote' && (
            <button
              type="button"
              className={`host-conn-btn ${selected.status === 'connected' ? 'connected' : ''}`}
              disabled={selected.status === 'connecting'}
              onClick={() => void onConnectHost(selected.id)}
            >
              <Plug size={11} />
              {selected.status === 'connected' ? '断开' : selected.status === 'connecting' ? '连接中' : '连接'}
            </button>
          )}
          <Tooltip content={locked ? '切换目录来源主机' : '选择目录来源主机'}><button
            type="button"
            className={`host-mini-btn host-switch-trigger ${menuOpen ? 'open' : ''}`}
            aria-expanded={menuOpen}
            aria-haspopup="listbox"
            onClick={() => setMenuOpen((v) => !v)}
          >
            <span>{locked ? '更改' : '选择主机'}</span>
            <ChevronDown size={12} />
          </button></Tooltip>
        </div>
      </div>

      {menuOpen && (
        <div className="project-host-dropdown" role="listbox" aria-label="选择目录来源主机">
          {hosts.map((h) => {
            const active = (selected?.id ?? 'local') === h.id
            return (
              <div
                key={h.id}
                role="option"
                aria-selected={active}
                className={`project-host-option ${active ? 'active' : ''}`}
                onClick={() => {
                  onHostId(h.id)
                  setMenuOpen(false)
                }}
              >
                <span className={`host-live-dot ${h.status}`} />
                <div className="project-host-option-text">
                  <strong>{h.kind === 'local' ? '本机' : h.name}</strong>
                  <small>
                    {h.kind === 'local'
                      ? '本地目录'
                      : `${h.address ?? ''} · ${h.status === 'connected' ? '已连接' : h.status === 'connecting' ? '连接中' : '未连接'}`}
                  </small>
                </div>
                {h.kind === 'remote' && (
                  <div className="project-host-option-ops" onClick={(e) => e.stopPropagation()}>
                    <Tooltip content="编辑远程主机"><button
                      type="button"
                      className="icon-btn-xs"
                      onClick={() => {
                        setMenuOpen(false)
                        onEditRemoteHost(h)
                      }}
                    >
                      <Pencil size={11} />
                    </button></Tooltip>
                    <Tooltip content="删除远程主机"><button
                      type="button"
                      className="icon-btn-xs is-danger"
                      onClick={() => {
                        setMenuOpen(false)
                        onRemoveRemoteHost(h)
                        if (h.id === hostId) onHostId('local')
                      }}
                    >
                      <Trash2 size={11} />
                    </button></Tooltip>
                  </div>
                )}
                {active && <Check size={13} className="project-host-option-check" />}
              </div>
            )
          })}
          <button
            type="button"
            className="project-host-option is-add"
            onClick={() => {
              setMenuOpen(false)
              onAddRemoteHost()
            }}
          >
            <Plus size={12} />
            <span>新增远程 SSH 主机…</span>
          </button>
        </div>
      )}

      {hostChanged && (
        <span className="project-host-change-hint">已更改目录来源主机，保存后生效，请确认下方项目目录有效。</span>
      )}
    </div>
  )
}

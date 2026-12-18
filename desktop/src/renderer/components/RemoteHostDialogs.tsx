import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  FolderOpen,
  HardDrive,
  Pencil,
  Plug,
  Plus,
  Server,
  Trash2,
  X,
} from 'lucide-react'
import type { UpsertHostInput } from '../../shared/ipc'
import { canReuseSshCredentials } from '../../shared/ssh-credentials'
import { normalizeRemoteAgentProxyUrl, normalizeRemoteNoProxy } from '../../shared/network-proxy'
import type { AuthMethod, HostConfig, Project } from '../../shared/types'
import type { ConfirmDialogState } from './BotSkillsDialog'
import { Tooltip } from './Tooltip'

export interface RemoteHostDialogsProps {
  hostsOpen: boolean
  onHostsOpenChange: (open: boolean) => void
  connectOpen: boolean
  onConnectOpenChange: (open: boolean) => void
  editingHost: HostConfig | null
  onOpenConnectModal: () => void
  onOpenEditHostModal: (host: HostConfig) => void
  hosts: HostConfig[]
  projects: Project[]
  onToggleHostConnection: (hostId: string) => Promise<void>
  onUpsertHost: (input: UpsertHostInput) => Promise<void>
  onRemoveHost: (hostId: string) => Promise<void>
  onRequestConfirm: (dialog: ConfirmDialogState) => void
}

export function RemoteHostDialogs({
  hostsOpen,
  onHostsOpenChange,
  connectOpen,
  onConnectOpenChange,
  editingHost,
  onOpenConnectModal,
  onOpenEditHostModal,
  hosts,
  projects,
  onToggleHostConnection,
  onUpsertHost,
  onRemoveHost,
  onRequestConfirm,
}: RemoteHostDialogsProps) {
  const [connHost, setConnHost] = useState('')
  const [connPort, setConnPort] = useState('22')
  const [connUser, setConnUser] = useState('root')
  const [connAuth, setConnAuth] = useState<AuthMethod>('password')
  const [connPassword, setConnPassword] = useState('')
  const [showConnPassword, setShowConnPassword] = useState(false)
  const [connKeyPath, setConnKeyPath] = useState('~/.ssh/id_ed25519')
  const [pickingKeyFile, setPickingKeyFile] = useState(false)
  const [connPassphrase, setConnPassphrase] = useState('')
  const [showConnPassphrase, setShowConnPassphrase] = useState(false)
  const [connAlias, setConnAlias] = useState('')
  const [connProxyJump, setConnProxyJump] = useState('')
  const [agentProxyUrl, setAgentProxyUrl] = useState('')
  const [remoteNoProxy, setRemoteNoProxy] = useState('')
  const [connKeepAlive, setConnKeepAlive] = useState('30')
  const [connError, setConnError] = useState('')
  const [testState, setTestState] = useState<'idle' | 'testing' | 'success'>('idle')
  const testId = useRef(0)
  const [connAdvancedOpen, setConnAdvancedOpen] = useState(false)

  useEffect(() => {
    if (!connectOpen) return
    setAgentProxyUrl(editingHost?.agentProxyUrl ?? '')
    setRemoteNoProxy(editingHost?.remoteNoProxy ?? '')
    if (editingHost) {
      setConnHost(editingHost.host ?? '')
      setConnPort(editingHost.port ?? '22')
      setConnUser(editingHost.username ?? 'root')
      setConnAuth(editingHost.authMethod ?? 'key')
      setConnPassword('')
      setShowConnPassword(false)
      setConnKeyPath(editingHost.keyPath ?? '~/.ssh/id_ed25519')
      setConnPassphrase('')
      setShowConnPassphrase(false)
      setConnAlias(editingHost.name !== editingHost.host ? editingHost.name : '')
      setConnProxyJump(editingHost.proxyJump ?? '')
      setConnKeepAlive(editingHost.keepAliveSec ?? '30')
      setConnError('')
      setConnAdvancedOpen(Boolean(editingHost.proxyJump || editingHost.name !== editingHost.host))
    } else {
      setConnHost('')
      setConnPort('22')
      setConnUser('root')
      setConnAuth('password')
      setConnPassword('')
      setShowConnPassword(false)
      setConnKeyPath('~/.ssh/id_ed25519')
      setConnPassphrase('')
      setShowConnPassphrase(false)
      setConnAlias('')
      setConnProxyJump('')
      setConnKeepAlive('30')
      setConnError('')
      setConnAdvancedOpen(false)
    }
  }, [connectOpen, editingHost])

  const editingHostId = editingHost?.id ?? null
  const connPreview = `${connUser.trim() || 'user'}@${connHost.trim() || 'host'}:${connPort.trim() || '22'}`
  const draft: UpsertHostInput = {
    id: editingHostId ?? undefined,
    name: connAlias.trim() || connHost.trim(),
    host: connHost.trim(),
    port: connPort.trim() || '22',
    username: connUser.trim(),
    authMethod: connAuth,
    password: connAuth === 'password' ? connPassword.trim() || undefined : undefined,
    keyPath: connAuth === 'key' ? connKeyPath.trim() : undefined,
    passphrase: connAuth === 'key' ? connPassphrase.trim() || undefined : undefined,
    proxyJump: connProxyJump.trim() || undefined,
    keepAliveSec: connKeepAlive.trim() || undefined,
  }
  const reuseCredentials = canReuseSshCredentials(editingHost, draft)
  const canSubmitConnection = Boolean(
    draft.host && draft.username && testState !== 'testing' &&
      (connAuth === 'password' ? reuseCredentials || draft.password : draft.keyPath),
  )

  // Ignore late results after the dialog closes or the user changes the draft.
  useEffect(() => {
    testId.current++
    setTestState('idle')
    setConnError('')
  }, [connectOpen, editingHostId, connHost, connPort, connUser, connAuth, connPassword, connKeyPath, connPassphrase, connProxyJump, connKeepAlive])

  async function testConnection() {
    if (!canSubmitConnection) return
    const id = ++testId.current
    setTestState('testing')
    setConnError('')
    try {
      const result = await window.desktopApi.hosts.testConnection(draft)
      if (id !== testId.current) return
      if (!result.ok) throw new Error(result.error)
      setTestState('success')
    } catch (err) {
      if (id !== testId.current) return
      setTestState('idle')
      setConnError(`连接失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  async function submitConnection() {
    if (!canSubmitConnection) return
    setTestState('idle')
    if (!/^\d+$/.test(draft.port) || Number(draft.port) < 1 || Number(draft.port) > 65535) {
      setConnError('SSH 端口应为 1–65535 的整数')
      return
    }
    const proxy = normalizeRemoteAgentProxyUrl(agentProxyUrl)
    if (!proxy.ok) {
      setConnError(proxy.message)
      return
    }
    const noProxy = normalizeRemoteNoProxy(remoteNoProxy)
    if (!noProxy.ok) {
      setConnError(noProxy.message)
      return
    }
    setConnError('')
    try {
      await onUpsertHost({
        ...draft,
        agentProxyUrl: proxy.value,
        remoteNoProxy: noProxy.value,
      })
      onConnectOpenChange(false)
    } catch (err) {
      setConnError(err instanceof Error ? err.message : String(err))
    }
  }

  const remoteHosts = hosts.filter((h) => h.kind === 'remote')
  const connectedCount = remoteHosts.filter((h) => h.status === 'connected').length

  return (
    <>
      {/* Remote Hosts Dialog */}
      <Dialog.Root open={hostsOpen} onOpenChange={onHostsOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog remote-hosts-dialog" aria-describedby="hosts-dialog-description">
            <div className="dialog-head adapter-dialog-head">
              <div>
                <Dialog.Title className="dialog-title-inline">远程主机</Dialog.Title>
                <Dialog.Description id="hosts-dialog-description">
                  管理用于挂载远程开发环境、远端 CLI 与源码目录的 SSH 主机。
                </Dialog.Description>
              </div>
              <Dialog.Close className="icon-btn" aria-label="关闭远程主机">
                <X size={18} />
              </Dialog.Close>
            </div>
            <div className="remote-hosts-bar">
              <div className="remote-hosts-pills">
                <span className="remote-hosts-pill is-active">SSH 主机 · {remoteHosts.length}</span>
                <span className={`remote-hosts-pill ${connectedCount > 0 ? 'is-online' : ''}`}>
                  已连接 · {connectedCount}
                </span>
              </div>
              <button
                type="button"
                className="button-primary remote-hosts-add-btn"
                onClick={onOpenConnectModal}
              >
                <Plus size={14} /> 添加远程主机
              </button>
            </div>
            <div className="remote-hosts-scroll">
              {remoteHosts.length > 0 ? (
                <div className="remote-host-list">
                  {remoteHosts.map((h) => {
                    const boundCount = projects.filter((p) => p.kind === 'project' && p.hostId === h.id).length
                    const authLabel = h.authMethod === 'key' ? '私钥认证' : '密码认证'
                    return (
                      <div key={h.id} className="remote-host-card">
                        <div className="remote-host-icon" aria-hidden="true">
                          <Server size={16} />
                          <span className={`remote-host-dot is-${h.status}`} />
                        </div>
                        <div className="remote-host-info">
                          <div className="remote-host-title-row">
                            <strong>{h.name}</strong>
                            <span className={`host-status-pill ${h.status}`}>
                              {h.status === 'connected' ? '已连接' : h.status === 'connecting' ? '连接中…' : '未连接'}
                            </span>
                          </div>
                          <div className="remote-host-address">
                            {h.address || `${h.username ? `${h.username}@` : ''}${h.host || ''}${h.port ? `:${h.port}` : ''}`}
                          </div>
                          <div className="remote-host-meta">
                            <span className="remote-host-chip">{authLabel}</span>
                            {h.proxyJump && (
                              <Tooltip content={`跳板机: ${h.proxyJump}`}><span className="remote-host-chip" >
                                跳板机 · {h.proxyJump}
                              </span></Tooltip>
                            )}
                            <span className="remote-host-chip">
                              {boundCount > 0 ? `已绑定 ${boundCount} 个项目` : '未绑定项目'}
                            </span>
                          </div>
                        </div>
                        <div className="remote-host-actions">
                          <button
                            type="button"
                            className={`remote-host-conn-btn ${h.status === 'connected' ? 'connected' : ''}`}
                            disabled={h.status === 'connecting'}
                            onClick={() => void onToggleHostConnection(h.id)}
                          >
                            <Plug size={13} />
                            {h.status === 'connected' ? '断开' : h.status === 'connecting' ? '连接中…' : '连接'}
                          </button>
                          <Tooltip content="编辑连接配置"><button
                            type="button"
                            className="remote-host-icon-btn"
                            aria-label={`编辑 ${h.name}`}
                            onClick={() => onOpenEditHostModal(h)}
                          >
                            <Pencil size={14} />
                          </button></Tooltip>
                          <Tooltip content="删除远程主机"><button
                            type="button"
                            className="remote-host-icon-btn is-danger"
                            aria-label={`删除 ${h.name}`}
                            onClick={() =>
                              onRequestConfirm({
                                title: `删除远程主机「${h.name}」`,
                                description: '删除后，已绑定该主机的项目将自动回退为本机目录，不会删除任何本地聊天记录。',
                                confirmLabel: '删除主机',
                                onConfirm: () => onRemoveHost(h.id),
                              })
                            }
                          >
                            <Trash2 size={14} />
                          </button></Tooltip>
                        </div>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div className="remote-hosts-empty">
                  <div className="remote-hosts-empty-icon" aria-hidden="true">
                    <Server size={22} />
                  </div>
                  <h4>尚未添加远程主机</h4>
                  <p>
                    添加 SSH 主机后，可在新建或编辑项目时直接绑定远端源码目录与开发环境。
                  </p>
                  <button
                    type="button"
                    className="button-secondary remote-hosts-add-btn"
                    onClick={onOpenConnectModal}
                  >
                    <Plus size={14} /> 添加第一台远程主机
                  </button>
                </div>
              )}
            </div>
            <div className="remote-hosts-footer">
              <div className="remote-hosts-footnote">
                <HardDrive size={13} />
                <span>项目与聊天记录均保存在本地，远程主机仅提供开发环境与源码目录。</span>
              </div>
              <Dialog.Close asChild>
                <button type="button" className="button-secondary">
                  关闭
                </button>
              </Dialog.Close>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Connect / Edit SSH Host Dialog */}
      <Dialog.Root open={connectOpen} onOpenChange={onConnectOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog connect-dialog">
            <div className="dialog-head connect-head">
              <div>
                <Dialog.Title className="dialog-title-inline">
                  {editingHostId ? '编辑远程主机' : '添加远程主机'}
                </Dialog.Title>
                <Dialog.Description className="connect-preview">{connPreview}</Dialog.Description>
              </div>
              <Dialog.Close className="icon-btn" aria-label="关闭">
                <X size={18} />
              </Dialog.Close>
            </div>
            <div className="connect-form">
              <div className="connect-row-host">
                <div>
                  <label className="field-label" htmlFor="conn-host">
                    主机
                  </label>
                  <input
                    id="conn-host"
                    className="field-input mono-input"
                    placeholder="192.168.1.10 或 hostname"
                    value={connHost}
                    onChange={(e) => setConnHost(e.target.value)}
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor="conn-port">
                    端口
                  </label>
                  <input
                    id="conn-port"
                    className="field-input mono-input"
                    placeholder="22"
                    value={connPort}
                    onChange={(e) => setConnPort(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <label className="field-label" htmlFor="conn-user">
                  用户名
                </label>
                <input
                  id="conn-user"
                  className="field-input mono-input"
                  placeholder="root"
                  value={connUser}
                  onChange={(e) => setConnUser(e.target.value)}
                />
              </div>
              <div className="auth-block">
                <div className="auth-row">
                  <span className="field-label">认证方式</span>
                  <div className="auth-switch" role="group" aria-label="认证方式">
                    <button
                      type="button"
                      className={connAuth === 'password' ? 'auth-active' : ''}
                      onClick={() => setConnAuth('password')}
                    >
                      密码
                    </button>
                    <button
                      type="button"
                      className={connAuth === 'key' ? 'auth-active' : ''}
                      onClick={() => setConnAuth('key')}
                    >
                      私钥
                    </button>
                  </div>
                </div>
                {connAuth === 'password' ? (
                  <div className="password-wrap">
                    <input
                      aria-label="密码"
                      type={showConnPassword ? 'text' : 'password'}
                      className="field-input mono-input"
                      placeholder={reuseCredentials ? '留空则保留原密码' : editingHostId ? '连接信息已变更，请重新输入密码' : '输入登录密码'}
                      value={connPassword}
                      onChange={(e) => setConnPassword(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void submitConnection()
                      }}
                    />
                    <button
                      type="button"
                      className="password-eye"
                      onClick={() => setShowConnPassword((v) => !v)}
                    >
                      {showConnPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                ) : (
                  <div className="key-auth-fields">
                    <div className="key-path-row">
                      <input
                        aria-label="私钥路径"
                        className="field-input mono-input"
                        placeholder="~/.ssh/id_ed25519"
                        value={connKeyPath}
                        onChange={(e) => setConnKeyPath(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void submitConnection()
                        }}
                      />
                      <button
                        type="button"
                        className="button-secondary key-path-browse"
                        disabled={pickingKeyFile}
                        onClick={() => {
                          if (pickingKeyFile) return
                          setPickingKeyFile(true)
                          void window.desktopApi.hosts
                            .pickKeyFile(connKeyPath)
                            .then((picked) => {
                              if (picked) setConnKeyPath(picked)
                            })
                            .finally(() => setPickingKeyFile(false))
                        }}
                      >
                        <FolderOpen size={14} /> {pickingKeyFile ? '打开中…' : '选择文件'}
                      </button>
                    </div>
                    <div className="password-wrap">
                      <input
                        aria-label="私钥口令（可选）"
                        type={showConnPassphrase ? 'text' : 'password'}
                        className="field-input mono-input"
                        placeholder={reuseCredentials && editingHost?.hasPassphrase ? '留空则保留原私钥口令' : '私钥口令 Passphrase（可选）'}
                        value={connPassphrase}
                        onChange={(e) => setConnPassphrase(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void submitConnection()
                        }}
                      />
                      <button
                        type="button"
                        className="password-eye"
                        onClick={() => setShowConnPassphrase((v) => !v)}
                      >
                        {showConnPassphrase ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                  </div>
                )}
              </div>
              <div>
                <label className="field-label" htmlFor="conn-agent-proxy">
                  远程代理（HTTP / HTTPS）<span className="field-optional">可选</span>
                </label>
                <input
                  id="conn-agent-proxy"
                  className="field-input mono-input"
                  placeholder="http://proxy.example:8080"
                  value={agentProxyUrl}
                  onChange={(e) => { setAgentProxyUrl(e.target.value); setConnError('') }}
                  aria-describedby="conn-agent-proxy-hint"
                  autoComplete="off"
                  spellCheck={false}
                />
                <p id="conn-agent-proxy-hint" className="field-hint">
                  填写远端主机能访问的代理地址；留空沿用远端代理环境。仅用于远程 Agent 和新开的远程终端，不影响 SSH 连接。终端的 shell 启动脚本仍可覆盖这些变量。
                </p>
              </div>
              <div>
                <label className="field-label" htmlFor="conn-no-proxy">
                  绕过代理（NO_PROXY）<span className="field-optional">可选</span>
                </label>
                <input
                  id="conn-no-proxy"
                  className="field-input mono-input"
                  placeholder="localhost,127.0.0.1,::1,.example.com"
                  value={remoteNoProxy}
                  onChange={(e) => { setRemoteNoProxy(e.target.value); setConnError('') }}
                  aria-describedby="conn-no-proxy-hint"
                  autoComplete="off"
                  spellCheck={false}
                />
                <p id="conn-no-proxy-hint" className="field-hint">
                  逗号分隔；留空沿用远端 NO_PROXY。保存后下一轮聊天生效，已打开的终端需重开。
                </p>
              </div>
              <button
                type="button"
                className="advanced-toggle"
                onClick={() => setConnAdvancedOpen((v) => !v)}
              >
                {connAdvancedOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span>高级选项</span>
              </button>
              {connAdvancedOpen && (
                <div className="advanced-fields">
                  <div>
                    <label className="field-label" htmlFor="conn-alias">
                      显示名称<span className="field-optional">可选</span>
                    </label>
                    <input
                      id="conn-alias"
                      className="field-input"
                      placeholder="例如：GPU 开发机"
                      value={connAlias}
                      onChange={(e) => setConnAlias(e.target.value)}
                    />
                  </div>
                  <div className="connect-row-even">
                    <div>
                      <label className="field-label" htmlFor="conn-jump">
                        跳板机 ProxyJump<span className="field-optional">可选</span>
                      </label>
                      <input
                        id="conn-jump"
                        className="field-input mono-input"
                        placeholder="bastion@jump.internal"
                        value={connProxyJump}
                        onChange={(e) => setConnProxyJump(e.target.value)}
                      />
                    </div>
                    <div>
                      <label className="field-label" htmlFor="conn-keepalive">
                        KeepAlive 间隔（秒）
                      </label>
                      <input
                        id="conn-keepalive"
                        className="field-input mono-input"
                        placeholder="30"
                        value={connKeepAlive}
                        onChange={(e) => setConnKeepAlive(e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
            <div className="connect-footer">
              {connError && <p role="alert" className="field-hint is-error connect-result">{connError}</p>}
              {testState === 'success' && <p role="status" className="field-hint is-ok connect-result">SSH 连接成功</p>}
              <button
                type="button"
                className="connect-test"
                disabled={!canSubmitConnection}
                onClick={() => void testConnection()}
              >
                <Plug size={14} /> {testState === 'testing' ? '测试中…' : '测试连接'}
              </button>
              <Dialog.Close asChild>
                <button type="button" className="connect-cancel">
                  取消
                </button>
              </Dialog.Close>
              <button
                type="button"
                className="connect-submit"
                disabled={!canSubmitConnection}
                onClick={() => void submitConnection()}
              >
                {editingHostId ? '保存修改' : '添加主机'}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  )
}

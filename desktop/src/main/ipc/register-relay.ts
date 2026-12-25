import { ipcMain } from 'electron'
import { isCliRelayEngine, type CliAdapterRelayDraft, type CliRelayEngine } from '../../shared/cli-relay'
import { IPC_CHANNELS, type PiRelayDraft } from '../../shared/ipc'
import { lookupModelFromModelsDev, refreshModelsDevCache } from '../storage/models-dev'
import { PiRelayService } from '../storage/pi-relay'
import type { IpcRegisterContext } from './context'

export function registerRelayIpcHandlers(ctx: IpcRegisterContext): void {
  const { bootstrap, cliRelayStore, sshPool, adapterRegistry } = ctx.services
  const { requireHost } = ctx

  const piRelay = new PiRelayService(() => bootstrap.getDataDir(), sshPool)

  ipcMain.handle(IPC_CHANNELS.PI_RELAY_GET, (_ev, hostId: string) => piRelay.get(requireHost(hostId)))
  ipcMain.handle(IPC_CHANNELS.PI_RELAY_APPLY, async (_ev, hostId: string, draft: PiRelayDraft, confirmed: boolean) => {
    const host = requireHost(hostId)
    const result = await piRelay.apply(host, draft, confirmed)
    await adapterRegistry.disposeHostEngine(host.id, 'pi')
    return result
  })
  ipcMain.handle(
    IPC_CHANNELS.PI_RELAY_LOOKUP_MODEL,
    (_ev, modelId: string, opts?: { forceRefresh?: boolean }) =>
      lookupModelFromModelsDev(modelId, { cacheDir: bootstrap.getDataDir(), forceRefresh: opts?.forceRefresh }),
  )
  ipcMain.handle(IPC_CHANNELS.PI_RELAY_REFRESH_MODELS_DEV, () => refreshModelsDevCache(bootstrap.getDataDir()))

  const assertCliRelayEngine = (engine: string): CliRelayEngine => {
    if (!isCliRelayEngine(engine)) throw new Error(`不支持的 CLI 适配器：${engine}`)
    return engine
  }

  ipcMain.handle(IPC_CHANNELS.CLI_RELAY_GET, async (_ev, hostId: string, engine: CliRelayEngine) => {
    const host = requireHost(hostId)
    const validEngine = assertCliRelayEngine(engine)
    const cfg = cliRelayStore.getPublicConfig(host.id, validEngine)
    const diagnostics = await cliRelayStore.inspectHostDiagnostics(host, validEngine, sshPool)
    return { ...cfg, diagnostics }
  })

  ipcMain.handle(
    IPC_CHANNELS.CLI_RELAY_SAVE,
    async (_ev, hostId: string, engine: CliRelayEngine, draft: CliAdapterRelayDraft) => {
      const host = requireHost(hostId)
      const validEngine = assertCliRelayEngine(engine)
      const saved = cliRelayStore.save(host.id, validEngine, draft)
      await adapterRegistry.disposeHostEngine(host.id, validEngine)
      const diagnostics = await cliRelayStore.inspectHostDiagnostics(host, validEngine, sshPool)
      return { ...saved, diagnostics }
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.CLI_RELAY_FETCH_GEMINI_MODELS,
    async (
      _ev,
      input: {
        hostId: string
        engine: 'gemini' | 'agy'
        baseUrl: string
        secret?: string
        relayId?: string
      },
    ) => {
      const host = requireHost(input.hostId)
      if (input.engine !== 'gemini' && input.engine !== 'agy') {
        throw new Error('仅 Gemini CLI 与 Antigravity 支持拉取 /v1beta/models 列表')
      }
      return cliRelayStore.fetchGeminiEndpointModels({
        host,
        engine: input.engine,
        baseUrl: input.baseUrl,
        secret: input.secret,
        relayId: input.relayId,
        sshPool,
      })
    },
  )
}

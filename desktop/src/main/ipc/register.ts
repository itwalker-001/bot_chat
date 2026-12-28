import { createIpcRegisterContext, type MainServices } from './context'
import { registerArtifactsIpcHandlers } from './register-artifacts'
import { registerHostIpcHandlers } from './register-hosts'
import { registerRelayIpcHandlers } from './register-relay'
import { registerRuntimeIpcHandlers } from './register-runtime'
import { registerSystemIpcHandlers } from './register-system'
import { registerWorkspaceIpcHandlers } from './register-workspace'

export type { MainServices }

export function registerIpcHandlers(services: MainServices): void {
  const ctx = createIpcRegisterContext(services)
  registerRelayIpcHandlers(ctx)
  registerSystemIpcHandlers(ctx)
  registerHostIpcHandlers(ctx)
  registerWorkspaceIpcHandlers(ctx)
  registerRuntimeIpcHandlers(ctx)
  registerArtifactsIpcHandlers(ctx)
}

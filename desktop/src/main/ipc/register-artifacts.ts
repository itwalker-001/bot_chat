import { dialog, ipcMain, shell } from 'electron'
import { IPC_CHANNELS } from '../../shared/ipc'
import type {
  AddGitArtifactSourceInput,
  AddLinkedArtifactSourceInput,
  CreateArtifactFromFileInput,
  CreateArtifactFromMessageInput,
  CreateArtifactWebShareInput,
  ImportArtifactFilesInput,
  ListScopedArtifactsInput,
  OpenArtifactPreviewInput,
  OpenSingleArtifactPreviewInput,
  PrepareArtifactAttachmentInput,
  RenameArtifactItemInput,
  UpdateArtifactShareInput,
} from '../../shared/project-artifacts'
import type { IpcRegisterContext } from './context'

export function registerArtifactsIpcHandlers(ctx: IpcRegisterContext): void {
  const { projectArtifacts, hostStore, getMainWindow } = ctx.services
  const { getStorageHost } = ctx

  ipcMain.handle(IPC_CHANNELS.ARTIFACTS_LIST, async (_ev, projectId: string) => {
    if (!projectArtifacts || typeof projectId !== 'string') return []
    return projectArtifacts.list(projectId)
  })

  ipcMain.handle(IPC_CHANNELS.ARTIFACTS_ADD_GIT, async (_ev, input: AddGitArtifactSourceInput) => {
    if (!projectArtifacts) return { ok: false, error: '产物服务未初始化' }
    return projectArtifacts.addGitSource(input)
  })

  ipcMain.handle(IPC_CHANNELS.ARTIFACTS_ADD_LINKED, async (_ev, input: AddLinkedArtifactSourceInput) => {
    if (!projectArtifacts) return { ok: false, error: '产物服务未初始化' }
    return projectArtifacts.addLinkedDirSource(input)
  })

  ipcMain.handle(IPC_CHANNELS.ARTIFACTS_IMPORT_FILES, async (_ev, input: ImportArtifactFilesInput) => {
    if (!projectArtifacts) return { ok: false, error: '产物服务未初始化' }
    let filePaths = input.filePaths
    if (!filePaths || filePaths.length === 0) {
      const win = getMainWindow?.()
      const options: Electron.OpenDialogOptions = {
        title: '选择要导入的原型或文档文件',
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: '原型与文档', extensions: ['html', 'htm', 'md', 'markdown', 'pdf'] },
          { name: '所有文件', extensions: ['*'] },
        ],
      }
      const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
      if (res.canceled || res.filePaths.length === 0) {
        return { ok: true, canceled: true }
      }
      filePaths = res.filePaths
    }
    return projectArtifacts.importFilesSource({ ...input, filePaths })
  })

  ipcMain.handle(IPC_CHANNELS.ARTIFACTS_SYNC, async (_ev, projectId: string, sourceId: string) => {
    if (!projectArtifacts) return { ok: false, error: '产物服务未初始化' }
    return projectArtifacts.syncSource(projectId, sourceId)
  })

  ipcMain.handle(IPC_CHANNELS.ARTIFACTS_LIST_BRANCHES, async (_ev, projectId: string, sourceId: string) => {
    if (!projectArtifacts) return { ok: false, branches: [], error: '产物服务未初始化' }
    return projectArtifacts.listBranches(projectId, sourceId)
  })

  ipcMain.handle(
    IPC_CHANNELS.ARTIFACTS_SWITCH_BRANCH,
    async (_ev, projectId: string, sourceId: string, branch: string) => {
      if (!projectArtifacts) return { ok: false, error: '产物服务未初始化' }
      return projectArtifacts.switchBranch(projectId, sourceId, branch)
    },
  )

  ipcMain.handle(IPC_CHANNELS.ARTIFACTS_REMOVE, async (_ev, projectId: string, sourceId: string) => {
    if (!projectArtifacts) return { ok: false, error: '产物服务未初始化' }
    return projectArtifacts.removeSource(projectId, sourceId)
  })

  ipcMain.handle(IPC_CHANNELS.ARTIFACTS_OPEN_PREVIEW, async (_ev, input: OpenArtifactPreviewInput) => {
    if (!projectArtifacts) return { ok: false, error: '产物服务未初始化' }
    return projectArtifacts.openPreview(input)
  })

  ipcMain.handle(IPC_CHANNELS.ARTIFACTS_OPEN_FOLDER, async (_ev, projectId: string, sourceId: string) => {
    if (!hostStore) return { ok: false, error: '存储服务未初始化' }
    const source = await hostStore.getArtifactSource(getStorageHost(), sourceId, projectId)
    if (!source) return { ok: false, error: '产物来源不存在' }
    if (source.hostId && source.hostId !== 'local') {
      return { ok: false, error: '远程主机目录不支持在本地资源管理器中打开' }
    }
    const err = await shell.openPath(source.localPath)
    return err ? { ok: false, error: err } : { ok: true }
  })

  ipcMain.handle(IPC_CHANNELS.ARTIFACTS_LIST_ITEMS, async (_ev, input: ListScopedArtifactsInput) => {
    if (!projectArtifacts || !input?.projectId) return []
    return projectArtifacts.listItems(input)
  })

  ipcMain.handle(
    IPC_CHANNELS.ARTIFACTS_CREATE_FROM_MESSAGE,
    async (_ev, input: CreateArtifactFromMessageInput) => {
      if (!projectArtifacts) return { ok: false, error: '产物服务未初始化' }
      return projectArtifacts.createFromMessage(input)
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.ARTIFACTS_CREATE_FROM_FILE,
    async (_ev, input: CreateArtifactFromFileInput) => {
      if (!projectArtifacts) return { ok: false, error: '产物服务未初始化' }
      return projectArtifacts.createFromFile(input)
    },
  )

  ipcMain.handle(IPC_CHANNELS.ARTIFACTS_UPDATE_SHARE, async (_ev, input: UpdateArtifactShareInput) => {
    if (!projectArtifacts) return { ok: false, error: '产物服务未初始化' }
    return projectArtifacts.updateShare(input)
  })

  ipcMain.handle(IPC_CHANNELS.ARTIFACTS_RENAME_ITEM, async (_ev, input: RenameArtifactItemInput) => {
    if (!projectArtifacts) return { ok: false, error: '产物服务未初始化' }
    return projectArtifacts.renameItem(input)
  })

  ipcMain.handle(IPC_CHANNELS.ARTIFACTS_DELETE_ITEM, async (_ev, projectId: string, artifactId: string) => {
    if (!projectArtifacts) return { ok: false, error: '产物服务未初始化' }
    return projectArtifacts.deleteItem(projectId, artifactId)
  })

  ipcMain.handle(
    IPC_CHANNELS.ARTIFACTS_OPEN_ITEM_PREVIEW,
    async (_ev, input: OpenSingleArtifactPreviewInput) => {
      if (!projectArtifacts) return { ok: false, error: '产物服务未初始化' }
      return projectArtifacts.openItemPreview(input)
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.ARTIFACTS_PREPARE_ATTACHMENT,
    async (_ev, input: PrepareArtifactAttachmentInput) => {
      if (!projectArtifacts) return { ok: false, error: '产物服务未初始化' }
      return projectArtifacts.prepareAttachment(input)
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.ARTIFACTS_WEB_SHARE_CREATE,
    async (_ev, input: CreateArtifactWebShareInput) => {
      if (!projectArtifacts) return { ok: false, error: '产物服务未初始化' }
      return projectArtifacts.createWebShare(input)
    },
  )

  ipcMain.handle(IPC_CHANNELS.ARTIFACTS_WEB_SHARE_LIST, async (_ev, projectId?: string) => {
    if (!projectArtifacts) return []
    return projectArtifacts.listWebShares(typeof projectId === 'string' ? projectId : undefined)
  })

  ipcMain.handle(IPC_CHANNELS.ARTIFACTS_WEB_SHARE_REVOKE, async (_ev, token: string) => {
    if (!projectArtifacts || typeof token !== 'string') return { ok: false, error: '参数无效' }
    return projectArtifacts.revokeWebShare(token)
  })

  ipcMain.handle(IPC_CHANNELS.ARTIFACTS_WEB_SHARE_STOP_ALL, async () => {
    if (!projectArtifacts) return { ok: true }
    return projectArtifacts.stopAllWebShares()
  })
}

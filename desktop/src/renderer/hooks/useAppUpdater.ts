import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  CNB_RELEASES_PAGE_URL,
  GITHUB_PROJECT_URL,
  type AppUpdateInstallResult,
  type AppUpdateState,
} from '@shared/app-updater'

export interface UseAppUpdaterReturn {
  state: AppUpdateState | null
  hasNewVersion: boolean
  isSkipped: boolean
  showRedDot: boolean
  showBanner: boolean
  installFallbackCommand: string
  checkForUpdates: () => Promise<void>
  downloadUpdate: () => Promise<void>
  cancelDownload: () => Promise<void>
  installUpdate: () => Promise<AppUpdateInstallResult>
  skipVersion: () => Promise<void>
  unskipVersion: () => Promise<void>
  dismissBanner: () => void
  openDownloadedFolder: () => Promise<void>
  openReleasePage: () => Promise<void>
  openProjectPage: () => Promise<void>
}

export function useAppUpdater(): UseAppUpdaterReturn {
  const [state, setState] = useState<AppUpdateState | null>(null)
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null)
  const [installFallbackCommand, setInstallFallbackCommand] = useState('')

  useEffect(() => {
    let active = true
    void window.desktopApi.update
      .getState()
      .then((initial) => {
        if (active) setState(initial)
      })
      .catch(() => {
        // Never disrupt renderer boot if update state cannot be queried.
      })
    const unsubscribe = window.desktopApi.update.onStateChange((next) => {
      if (!active) return
      setState(next)
      if (next.status === 'available' || next.status === 'up-to-date') {
        setInstallFallbackCommand('')
      }
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  const releaseVersion = state?.release?.version
  const hasNewVersion = useMemo(() => {
    if (!state || !releaseVersion) return false
    return (
      state.status === 'available' ||
      state.status === 'downloading' ||
      state.status === 'downloaded' ||
      state.status === 'installing' ||
      (state.status === 'error' && Boolean(state.release))
    )
  }, [state, releaseVersion])

  const isSkipped = Boolean(releaseVersion && state?.skippedVersion === releaseVersion)
  const isActiveProgress =
    state?.status === 'downloading' ||
    state?.status === 'downloaded' ||
    state?.status === 'installing'

  // Red dot stays visible whenever a non-skipped update exists or download/install is active.
  const showRedDot = Boolean(hasNewVersion && (!isSkipped || isActiveProgress))

  // Top banner shows for non-skipped updates (unless dismissed for this session), and always during download/downloaded/installing.
  const showBanner = Boolean(
    hasNewVersion &&
      (isActiveProgress || (!isSkipped && releaseVersion && dismissedVersion !== releaseVersion)),
  )

  const checkForUpdates = useCallback(async () => {
    setInstallFallbackCommand('')
    const next = await window.desktopApi.update.check({ manual: true })
    setState(next)
  }, [])

  const downloadUpdate = useCallback(async () => {
    setInstallFallbackCommand('')
    setDismissedVersion(null)
    const next = await window.desktopApi.update.download()
    setState(next)
  }, [])

  const cancelDownload = useCallback(async () => {
    const next = await window.desktopApi.update.cancelDownload()
    setState(next)
  }, [])

  const installUpdate = useCallback(async () => {
    const res = await window.desktopApi.update.install()
    if (res.fallbackCommand) {
      setInstallFallbackCommand(res.fallbackCommand)
    } else if (res.ok) {
      setInstallFallbackCommand('')
    }
    return res
  }, [])

  const skipVersion = useCallback(async () => {
    if (!releaseVersion) return
    const next = await window.desktopApi.update.skipVersion(releaseVersion)
    setState(next)
    setDismissedVersion(releaseVersion)
  }, [releaseVersion])

  const unskipVersion = useCallback(async () => {
    const next = await window.desktopApi.update.skipVersion(undefined)
    setState(next)
    setDismissedVersion(null)
  }, [])

  const dismissBanner = useCallback(() => {
    if (releaseVersion) {
      setDismissedVersion(releaseVersion)
    }
  }, [releaseVersion])

  const openDownloadedFolder = useCallback(async () => {
    await window.desktopApi.update.openDownloadedFolder()
  }, [])

  const openReleasePage = useCallback(async () => {
    const url = state?.release?.htmlUrl || CNB_RELEASES_PAGE_URL
    await window.desktopApi.window.openExternal(url)
  }, [state?.release?.htmlUrl])

  const openProjectPage = useCallback(async () => {
    await window.desktopApi.window.openExternal(GITHUB_PROJECT_URL)
  }, [])

  return {
    state,
    hasNewVersion,
    isSkipped,
    showRedDot,
    showBanner,
    installFallbackCommand,
    checkForUpdates,
    downloadUpdate,
    cancelDownload,
    installUpdate,
    skipVersion,
    unskipVersion,
    dismissBanner,
    openDownloadedFolder,
    openReleasePage,
    openProjectPage,
  }
}

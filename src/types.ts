export type Language = 'zh' | 'en'
export type StartupMode = 'auto' | 'on-demand' | 'manual'
export type WindowMode = 'multiwindow' | 'rootless' | 'single' | 'fullscreen'
export type DisplayMode = 'auto' | 'fixed'
export type ProfileX11Policy = 'inherit' | 'enabled' | 'disabled'
export type XServerState = 'stopped' | 'starting' | 'running' | 'external' | 'native' | 'error'
export type ProvisionState = 'idle' | 'checking' | 'downloading' | 'verifying' | 'extracting' | 'failed'

export const DEFAULT_HTTPS_MIRRORS: string[] = [
  'https://ghfast.top/',
  'https://gh-proxy.com/',
  'https://ghproxy.net/',
]

export interface GuiHubConfig {
  configVersion?: number
  language: Language
  /** Custom user-writable data dir (empty = ~/.config/tabby/gui-hub) */
  dataDir: string
  /** Optional custom path to portable vcxsrv.exe / XWin_MobaX.exe / Xming.exe */
  customBinaryPath: string
  /** Optional custom portable .zip URL (corporate intranet or manual override) */
  portableDownloadUrl: string
  /** Silently download portable VcXsrv in background right after plugin installation on Windows */
  autoDownloadRuntime: boolean
  /** Try GitHub direct first; automatically fail over to HTTPS mirrors if unreachable */
  enableMirrorFallback: boolean
  /** Require pinned SHA-256, GitHub direct manifest, or 2-mirror consensus before accepting mirror files */
  strictMirrorVerification: boolean
  /** Editable list of HTTPS mirror prefixes (must be https://) */
  mirrorPrefixes: string[]
  /** Optional HTTP/HTTPS proxy URL (empty = inherit HTTPS_PROXY / HTTP_PROXY) */
  proxyUrl: string
  /** Optional 64-char hex SHA-256 pin for zero-trust mirror verification */
  pinnedSha256: string
  startupMode: StartupMode
  stopOnExit: boolean
  reuseExternalServer: boolean
  displayMode: DisplayMode
  displayNumber: number
  windowMode: WindowMode
  singleWindowSize: string
  clipboard: boolean
  nativeOpenGL: boolean
  disableAccessControl: boolean
  dpiAuto: boolean
  hideTrayIcon: boolean
  extraArgs: string
  autoEnableSshX11: boolean
  autoSyncTabbyDisplay: boolean
  passiveErrorHints: boolean
  profilePolicies: Record<string, ProfileX11Policy>
  customTestCommand: string
}

export interface InstalledManifest {
  version: string
  sha256: string
  source: string
  trustLevel: 'pinned' | 'github-direct' | 'mirror-consensus' | 'mirror-single' | 'manual'
  installedAt: string
}

export interface RuntimeInfo {
  installed: boolean
  source: 'managed' | 'custom' | 'detected' | 'native' | 'none'
  dataDir: string
  managedDir: string
  binaryPath: string | null
  binaryName: string | null
  fileCount: number
  totalSizeMB: number
  installedManifest: InstalledManifest | null
}

export interface XServerLogEntry {
  time: string
  level: 'info' | 'warn' | 'error'
  message: string
}

export interface XServerStatusSnapshot {
  state: XServerState
  platform: string
  display: string | null
  displayNumber: number | null
  port: number | null
  pid: number | null
  binaryPath: string | null
  startedAt: number | null
  lastError: string | null
  managedByPlugin: boolean
  provisionState: ProvisionState
  provisionPercent: number
  provisionSource: string | null
  provisionDetail: string | null
  provisionError: string | null
}

export interface X11ProbeResult {
  reachable: boolean
  x11ProtocolValid: boolean
  accessDenied: boolean
  endpoint: string
  latencyMs: number
  detail: string
}

export interface ProvisionProgress {
  phase: 'checking' | 'downloading' | 'verifying' | 'extracting' | 'done'
  percent: number
  detail: string
  source?: string
}

export const CURRENT_CONFIG_VERSION = 2

export const DEFAULT_GUI_HUB_CONFIG: GuiHubConfig = {
  configVersion: CURRENT_CONFIG_VERSION,
  language: 'zh',
  dataDir: '',
  customBinaryPath: '',
  portableDownloadUrl: '',
  autoDownloadRuntime: true,
  enableMirrorFallback: true,
  strictMirrorVerification: true,
  mirrorPrefixes: [...DEFAULT_HTTPS_MIRRORS],
  proxyUrl: '',
  pinnedSha256: '',
  startupMode: 'on-demand',
  stopOnExit: true,
  reuseExternalServer: true,
  displayMode: 'auto',
  displayNumber: 0,
  windowMode: 'multiwindow',
  singleWindowSize: '1280x800',
  clipboard: true,
  nativeOpenGL: false,
  disableAccessControl: true,
  dpiAuto: true,
  hideTrayIcon: false,
  extraArgs: '',
  autoEnableSshX11: false,
  autoSyncTabbyDisplay: true,
  passiveErrorHints: true,
  profilePolicies: {},
  customTestCommand: 'xclock &',
}

export function getGuiHubConfig(config: { store?: any }): GuiHubConfig {
  if (!config?.store) {
    return JSON.parse(JSON.stringify(DEFAULT_GUI_HUB_CONFIG))
  }
  if (!config.store.guiHub) {
    config.store.guiHub = JSON.parse(JSON.stringify(DEFAULT_GUI_HUB_CONFIG))
  }
  const cfg = config.store.guiHub as GuiHubConfig
  // One-time migration from v1.0.0/v1.0.1 global defaults to v1.0.2 per-session & stable -nowgl defaults
  if (!cfg.configVersion || cfg.configVersion < CURRENT_CONFIG_VERSION) {
    cfg.startupMode = 'on-demand'
    cfg.autoEnableSshX11 = false
    cfg.nativeOpenGL = false
    cfg.configVersion = CURRENT_CONFIG_VERSION
  }
  if (cfg.language !== 'zh' && cfg.language !== 'en') cfg.language = 'zh'
  if (typeof cfg.dataDir !== 'string') cfg.dataDir = ''
  if (typeof cfg.customBinaryPath !== 'string') cfg.customBinaryPath = ''
  if (typeof cfg.portableDownloadUrl !== 'string') cfg.portableDownloadUrl = ''
  if (typeof cfg.autoDownloadRuntime !== 'boolean') cfg.autoDownloadRuntime = true
  if (typeof cfg.enableMirrorFallback !== 'boolean') cfg.enableMirrorFallback = true
  if (typeof cfg.strictMirrorVerification !== 'boolean') cfg.strictMirrorVerification = true
  if (!Array.isArray(cfg.mirrorPrefixes)) {
    cfg.mirrorPrefixes = [...DEFAULT_HTTPS_MIRRORS]
  }
  if (typeof cfg.proxyUrl !== 'string') cfg.proxyUrl = ''
  if (typeof cfg.pinnedSha256 !== 'string') cfg.pinnedSha256 = ''
  if (!['auto', 'on-demand', 'manual'].includes(cfg.startupMode)) cfg.startupMode = 'on-demand'
  if (typeof cfg.stopOnExit !== 'boolean') cfg.stopOnExit = true
  if (typeof cfg.reuseExternalServer !== 'boolean') cfg.reuseExternalServer = true
  if (cfg.displayMode !== 'auto' && cfg.displayMode !== 'fixed') cfg.displayMode = 'auto'
  if (typeof cfg.displayNumber !== 'number' || Number.isNaN(cfg.displayNumber)) cfg.displayNumber = 0
  cfg.displayNumber = Math.max(0, Math.min(99, Math.floor(cfg.displayNumber)))
  if (!['multiwindow', 'rootless', 'single', 'fullscreen'].includes(cfg.windowMode)) {
    cfg.windowMode = 'multiwindow'
  }
  if (typeof cfg.singleWindowSize !== 'string' || !cfg.singleWindowSize.trim()) {
    cfg.singleWindowSize = '1280x800'
  }
  if (typeof cfg.clipboard !== 'boolean') cfg.clipboard = true
  if (typeof cfg.nativeOpenGL !== 'boolean') cfg.nativeOpenGL = false
  if (typeof cfg.disableAccessControl !== 'boolean') cfg.disableAccessControl = true
  if (typeof cfg.dpiAuto !== 'boolean') cfg.dpiAuto = true
  if (typeof cfg.hideTrayIcon !== 'boolean') cfg.hideTrayIcon = false
  if (typeof cfg.extraArgs !== 'string') cfg.extraArgs = ''
  if (typeof cfg.autoEnableSshX11 !== 'boolean') cfg.autoEnableSshX11 = false
  if (typeof cfg.autoSyncTabbyDisplay !== 'boolean') cfg.autoSyncTabbyDisplay = true
  if (typeof cfg.passiveErrorHints !== 'boolean') cfg.passiveErrorHints = true
  if (!cfg.profilePolicies || typeof cfg.profilePolicies !== 'object') cfg.profilePolicies = {}
  if (typeof cfg.customTestCommand !== 'string' || !cfg.customTestCommand.trim()) {
    cfg.customTestCommand = 'xclock &'
  }
  return cfg
}

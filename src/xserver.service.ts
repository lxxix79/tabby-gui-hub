import { Injectable, NgZone, OnDestroy, Optional } from '@angular/core'
import { ChildProcess, execFileSync, spawn } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import { Subject, Subscription } from 'rxjs'
import {
  AppService,
  BaseTabComponent,
  ConfigService,
  HotkeysService,
  NotificationsService,
  PlatformService,
  SplitTabComponent,
} from 'tabby-core'
import { SettingsTabComponent } from 'tabby-settings'
import { BaseTerminalTabComponent } from 'tabby-terminal'
import { I18nKey, tr } from './i18n'
import {
  autoProvisionPortableRuntime,
  downloadAndProvisionPortableArchive,
  importLocalDirectory,
  importLocalZipArchive,
  inspectRuntime,
  removeManagedRuntime,
} from './runtime-provisioner'
import { tryPatchTabbySshModule } from './ssh-bridge-patch'
import {
  GuiHubConfig,
  Language,
  ProfileX11Policy,
  ProvisionProgress,
  ProvisionState,
  RuntimeInfo,
  X11ProbeResult,
  XServerLogEntry,
  XServerState,
  XServerStatusSnapshot,
  getGuiHubConfig,
} from './types'
import {
  buildXServerArgs,
  detectNativeDisplay,
  findAvailableDisplay,
  locateXServerBinary,
  probeTcpPort,
  probeUnixSocket,
  probeX11TcpServer,
  resolveDataDir,
  resolvePidFilePath,
} from './x11-utils'

interface PidFileData {
  pid: number
  displayNumber: number
  display: string
  binaryPath: string
  startedAt: number
}

const MAX_LOGS = 200

@Injectable({ providedIn: 'root' })
export class GuiHubService implements OnDestroy {
  readonly stateChanged$ = new Subject<void>()

  private child: ChildProcess | null = null
  private managedPid: number | null = null
  private state: XServerState = 'stopped'
  private activeDisplay: string | null = null
  private activeDisplayNumber: number | null = null
  private activePort: number | null = null
  private activeBinaryPath: string | null = null
  private startedAt: number | null = null
  private lastError: string | null = null
  private managedByPlugin = false

  private provisionState: ProvisionState = 'idle'
  private provisionPercent = 0
  private provisionSource: string | null = null
  private provisionDetail: string | null = null
  private provisionError: string | null = null
  private provisionPromise: Promise<boolean> | null = null

  private logs: XServerLogEntry[] = []
  private subs = new Subscription()
  private healthTimer: ReturnType<typeof setInterval> | null = null
  private startPromise: Promise<boolean> | null = null
  private lastStartFailureAt = 0
  private initialized = false
  private shuttingDown = false
  private beforeUnloadHandler: (() => void) | null = null
  private processExitHandler: (() => void) | null = null

  constructor(
    public config: ConfigService,
    private app: AppService,
    private hotkeys: HotkeysService,
    private notifications: NotificationsService,
    private ngZone: NgZone,
    @Optional() public platform?: PlatformService,
  ) {}

  get store(): GuiHubConfig {
    return getGuiHubConfig(this.config)
  }

  t(key: I18nKey, params?: Record<string, string | number>): string {
    return tr(this.store.language, key, params)
  }

  setLanguage(lang: Language): void {
    this.store.language = lang
    this.save()
  }

  save(): void {
    this.config.save()
    this.emitChange()
  }

  getLogs(): XServerLogEntry[] {
    return this.logs
  }

  clearLogs(): void {
    this.logs = []
    this.emitChange()
  }

  getRuntimeInfo(): RuntimeInfo {
    const cfg = this.store
    return inspectRuntime(cfg.dataDir, cfg.customBinaryPath)
  }

  getStatus(): XServerStatusSnapshot {
    return {
      state: this.state,
      platform: process.platform,
      display: this.activeDisplay,
      displayNumber: this.activeDisplayNumber,
      port: this.activePort,
      pid: this.managedPid,
      binaryPath: this.activeBinaryPath,
      startedAt: this.startedAt,
      lastError: this.lastError,
      managedByPlugin: this.managedByPlugin,
      provisionState: this.provisionState,
      provisionPercent: this.provisionPercent,
      provisionSource: this.provisionSource,
      provisionDetail: this.provisionDetail,
      provisionError: this.provisionError,
    }
  }

  isProvisioning(): boolean {
    return (
      this.provisionState === 'checking' ||
      this.provisionState === 'downloading' ||
      this.provisionState === 'verifying' ||
      this.provisionState === 'extracting'
    )
  }

  isActive(): boolean {
    return this.state === 'running' || this.state === 'external' || this.state === 'native'
  }

  init(): void {
    if (this.initialized) return
    this.initialized = true

    // Hot-patch Tabby <= 1.0.238 unserialized SSHSession.setupSocketChannelEvents to prevent X11 disconnects
    tryPatchTabbySshModule((level, msg) => this.log(level, msg))

    this.subs.add(
      this.hotkeys.hotkey$.subscribe((hotkey: string) => {
        if (hotkey === 'gui-hub:toggle-server') {
          this.ngZone.run(() => {
            if (this.isActive() && this.managedByPlugin) {
              this.stop(false)
            } else {
              void this.start(false)
            }
          })
        } else if (hotkey === 'gui-hub:test-x11') {
          this.ngZone.run(() => {
            this.runRemoteDiagnostic()
          })
        }
      }),
    )

    this.subs.add(
      this.config.changed$.subscribe(() => {
        this.emitChange()
      }),
    )

    this.beforeUnloadHandler = () => {
      this.cleanupOnExitSync()
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('beforeunload', this.beforeUnloadHandler)
    }

    this.processExitHandler = () => {
      this.cleanupOnExitSync()
    }
    try {
      process.on('exit', this.processExitHandler)
    } catch {
      // ignore in restricted renderer contexts
    }

    const onReady = () => {
      void this.bootstrapAfterConfigReady()
    }

    if (this.config.store) {
      onReady()
    } else if (this.config.ready$) {
      this.subs.add(this.config.ready$.subscribe(() => onReady()))
    }
  }

  ngOnDestroy(): void {
    this.cleanupOnExitSync()
    this.stopHealthCheck()
    this.subs.unsubscribe()
    if (this.beforeUnloadHandler && typeof window !== 'undefined') {
      window.removeEventListener('beforeunload', this.beforeUnloadHandler)
    }
    if (this.processExitHandler) {
      try {
        process.removeListener('exit', this.processExitHandler)
      } catch {
        // ignore
      }
    }
  }

  private async bootstrapAfterConfigReady(): Promise<void> {
    const cfg = this.store
    await this.recoverOrCleanPreviousPid()

    if (process.platform !== 'win32' && !cfg.customBinaryPath.trim()) {
      await this.start(true)
      return
    }

    // Check if an external X server is already running
    if (cfg.reuseExternalServer && !this.isActive()) {
      const reused = await this.checkExistingExternalServer()
      if (reused) return
    }

    // Check if portable runtime is installed; if not, silently download in background right after install!
    const located = locateXServerBinary(cfg.dataDir, cfg.customBinaryPath)
    if (!located.binaryPath) {
      if (cfg.autoDownloadRuntime) {
        this.log('info', 'Portable X Server not found after plugin install; starting silent background download (GitHub Direct -> Safe HTTPS Mirrors)...')
        void this.autoProvisionRuntime(true).then(ok => {
          if (ok && this.store.startupMode === 'auto' && !this.isActive()) {
            void this.start(true)
          }
        })
      }
      return
    }

    if (cfg.startupMode === 'auto' && !this.isActive()) {
      await this.start(true)
    }
  }

  async autoProvisionRuntime(
    silent = true,
    onProgress?: (p: ProvisionProgress) => void,
  ): Promise<boolean> {
    if (this.provisionPromise) {
      return this.provisionPromise
    }

    this.provisionPromise = this.doAutoProvision(silent, onProgress).finally(() => {
      this.provisionPromise = null
    })
    return this.provisionPromise
  }

  private async doAutoProvision(
    silent: boolean,
    onProgress?: (p: ProvisionProgress) => void,
  ): Promise<boolean> {
    const cfg = this.store
    this.provisionState = 'checking'
    this.provisionPercent = 2
    this.provisionSource = 'GitHub Direct'
    this.provisionDetail = 'Checking runtime release...'
    this.provisionError = null
    this.emitChange()

    try {
      const result = await autoProvisionPortableRuntime(
        {
          customDataDir: cfg.dataDir,
          customDownloadUrl: cfg.portableDownloadUrl,
          enableMirrorFallback: cfg.enableMirrorFallback,
          strictMirrorVerification: cfg.strictMirrorVerification,
          mirrorPrefixes: cfg.mirrorPrefixes,
          proxyUrl: cfg.proxyUrl,
          pinnedSha256: cfg.pinnedSha256,
        },
        p => {
          this.provisionState = p.phase === 'done' ? 'idle' : p.phase
          this.provisionPercent = p.percent
          this.provisionSource = p.source || this.provisionSource
          this.provisionDetail = p.detail
          this.emitChange()
          onProgress?.(p)
        },
        (level, msg) => this.log(level, msg),
      )

      this.provisionState = 'idle'
      this.provisionPercent = 100
      this.provisionSource = result.source
      this.provisionDetail = null
      this.provisionError = null
      this.log(
        'info',
        `Portable runtime ready: ${result.binaryPath} (v${result.version}, ${result.source}, trust=${result.trustLevel}, sha256=${result.sha256.slice(0, 12)}...).`,
      )
      this.emitChange()

      if (!silent) {
        this.notifications.info(this.t('notifImported', { bin: result.binaryPath }))
      }
      return true
    } catch (err: any) {
      const msg = err?.message || String(err)
      this.provisionState = 'failed'
      this.provisionPercent = 0
      this.provisionError = msg
      this.provisionDetail = null
      this.log('warn', `Auto-download did not complete: ${msg}`)
      this.emitChange()

      if (!silent) {
        this.notifications.error(this.t('notifImportFailed', { err: msg }))
      }
      return false
    }
  }

  private async recoverOrCleanPreviousPid(): Promise<void> {
    const pidFile = resolvePidFilePath(this.store.dataDir)
    if (!fs.existsSync(pidFile)) return

    try {
      const raw = JSON.parse(fs.readFileSync(pidFile, 'utf8')) as PidFileData
      if (raw?.pid && typeof raw.displayNumber === 'number') {
        const alive = this.isPidAlive(raw.pid)
        const portOpen = alive && await probeTcpPort('127.0.0.1', 6000 + raw.displayNumber, 300)
        if (alive && portOpen) {
          this.managedPid = raw.pid
          this.activeDisplayNumber = raw.displayNumber
          this.activePort = 6000 + raw.displayNumber
          this.activeDisplay = raw.display || `127.0.0.1:${raw.displayNumber}.0`
          this.activeBinaryPath = raw.binaryPath || null
          this.startedAt = raw.startedAt || Date.now()
          this.managedByPlugin = true
          this.state = 'running'
          this.syncTabbyDisplay(this.activeDisplay)
          this.log('info', `Recovered previously managed X Server (PID ${raw.pid}, ${this.activeDisplay}).`)
          this.startHealthCheck()
          this.emitChange()
          return
        }
      }
    } catch {
      // ignore malformed pid file
    }

    this.removePidFile()
  }

  private async checkExistingExternalServer(): Promise<boolean> {
    if (process.platform !== 'win32') return false
    const cfg = this.store
    const port = 6000 + cfg.displayNumber
    const probe = await probeX11TcpServer('127.0.0.1', port, 400)
    if (probe.reachable && probe.x11ProtocolValid) {
      this.state = 'external'
      this.activeDisplayNumber = cfg.displayNumber
      this.activePort = port
      this.activeDisplay = `127.0.0.1:${cfg.displayNumber}.0`
      this.managedByPlugin = false
      this.managedPid = null
      this.startedAt = Date.now()
      this.lastError = null
      this.syncTabbyDisplay(this.activeDisplay)
      this.log('info', `Detected existing local X Server at ${this.activeDisplay} (${probe.detail}).`)
      this.startHealthCheck()
      this.emitChange()
      return true
    }
    return false
  }

  async ensureRunning(silent = true): Promise<boolean> {
    if (this.isActive()) return true
    if (silent && this.lastStartFailureAt > 0 && Date.now() - this.lastStartFailureAt < 15000) {
      return false
    }
    return this.start(silent)
  }

  async start(silent = false): Promise<boolean> {
    if (this.startPromise) {
      return this.startPromise
    }
    this.startPromise = this.doStart(silent).finally(() => {
      this.startPromise = null
    })
    return this.startPromise
  }

  private async doStart(silent: boolean): Promise<boolean> {
    const cfg = this.store
    this.lastError = null

    if (this.state === 'running' && this.managedPid && this.isPidAlive(this.managedPid)) {
      if (this.activeDisplay) this.syncTabbyDisplay(this.activeDisplay)
      return true
    }

    // Native Linux / macOS mode when no custom Windows binary is forced
    if (process.platform !== 'win32' && !cfg.customBinaryPath.trim()) {
      const native = detectNativeDisplay()
      if (native.display) {
        this.state = 'native'
        this.activeDisplay = native.display
        this.activeDisplayNumber = native.displayNumber
        this.activePort = null
        this.activeBinaryPath = native.socketPath || native.display
        this.managedByPlugin = false
        this.managedPid = null
        this.startedAt = Date.now()
        this.syncTabbyDisplay(native.display)
        this.log('info', `Using native system X11 display: ${native.display}`)
        this.emitChange()
        if (!silent) {
          this.notifications.info(this.t('notifStarted', { display: native.display }))
        }
        return true
      }

      this.state = 'stopped'
      this.lastError = 'No native DISPLAY detected (e.g. headless session or XQuartz not running).'
      this.log('warn', this.lastError)
      this.emitChange()
      if (!silent) {
        this.notifications.error(this.t('notifStartFailed', { err: this.lastError }))
      }
      return false
    }

    // Reuse existing X server on Windows if enabled
    if (cfg.reuseExternalServer) {
      const reused = await this.checkExistingExternalServer()
      if (reused) {
        if (!silent && this.activeDisplay) {
          this.notifications.info(this.t('notifStarted', { display: this.activeDisplay }))
        }
        return true
      }
    }

    // If a silent background download is currently in flight, await it first
    if (this.provisionPromise) {
      this.log('info', 'Waiting for background portable X Server download to finish...')
      await this.provisionPromise
    }

    let located = locateXServerBinary(cfg.dataDir, cfg.customBinaryPath)
    if (!located.binaryPath && cfg.autoDownloadRuntime) {
      const ok = await this.autoProvisionRuntime(silent)
      if (ok) {
        located = locateXServerBinary(cfg.dataDir, cfg.customBinaryPath)
      }
    }

    if (!located.binaryPath) {
      this.state = 'stopped'
      this.lastError = this.provisionError || 'Portable X Server binary not found.'
      this.log('warn', 'Portable X Server binary not found. Open Settings → GUI Hub to retry download or import portable VcXsrv.')
      this.emitChange()
      if (!silent) {
        this.notifications.error(this.t('notifNoRuntime'))
      }
      return false
    }

    const displayNum = cfg.displayMode === 'auto'
      ? await findAvailableDisplay(cfg.displayNumber, 25)
      : cfg.displayNumber
    const port = 6000 + displayNum
    const displayStr = `127.0.0.1:${displayNum}.0`
    const args = buildXServerArgs(cfg, displayNum, located.binaryPath)

    this.state = 'starting'
    this.activeBinaryPath = located.binaryPath
    this.activeDisplayNumber = displayNum
    this.activePort = port
    this.activeDisplay = displayStr
    this.managedByPlugin = true
    this.emitChange()

    this.log('info', `Spawning: "${located.binaryPath}" ${args.join(' ')}`)

    let exitedEarly = false
    let earlyExitDetail = ''
    let clipboardConnected = false
    let stderrSignaledReady = false
    const recentStderr: string[] = []

    try {
      const child = spawn(located.binaryPath, args, {
        cwd: path.dirname(located.binaryPath),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })

      this.child = child
      this.managedPid = child.pid || null

      child.stdout?.on('data', (chunk: Buffer) => {
        const line = chunk.toString('utf8').trim()
        if (line) this.log('info', `[stdout] ${line}`)
      })

      child.stderr?.on('data', (chunk: Buffer) => {
        const line = chunk.toString('utf8').trim()
        if (line) {
          this.log('warn', `[stderr] ${line}`)
          recentStderr.push(line.split(/\r?\n/).pop() || line)
          if (recentStderr.length > 4) recentStderr.shift()
          if (line.includes('winClipboardProc - xcb_connect') && line.includes('successfully opened')) {
            clipboardConnected = true
            stderrSignaledReady = true
          } else if (line.includes('Using Composite redirection')) {
            stderrSignaledReady = true
          }
        }
      })

      child.once('error', (err: any) => {
        exitedEarly = true
        earlyExitDetail = err?.message || String(err)
        this.log('error', `Process spawn error: ${earlyExitDetail}`)
      })

      child.once('exit', (code, signal) => {
        const wasCurrent = this.child === child
        if (!wasCurrent) return

        exitedEarly = true
        let extra = ''
        if (code === 3221225781 || code === -1073741515) {
          extra = ' (0xC0000135: missing DLL — ensure all VcXsrv DLLs are in the same folder as vcxsrv.exe)'
        }
        earlyExitDetail = `Exited with code ${code ?? 'null'} signal ${signal ?? 'none'}${extra}`

        this.child = null
        this.managedPid = null
        this.removePidFile()
        this.stopHealthCheck()

        if (!this.shuttingDown) {
          this.state = this.state === 'starting' ? 'error' : 'stopped'
          if (code && code !== 0) {
            this.lastError = earlyExitDetail
            this.log('error', earlyExitDetail)
          } else {
            this.log('info', `X Server exited cleanly (${earlyExitDetail}).`)
          }
          this.emitChange()
        }
      })
    } catch (err: any) {
      this.state = 'error'
      this.lastError = err?.message || String(err)
      this.log('error', `Failed to spawn X Server: ${this.lastError}`)
      this.emitChange()
      if (!silent) {
        this.notifications.error(this.t('notifStartFailed', { err: this.lastError }))
      }
      return false
    }

    // Wait for VcXsrv to finish internal initialization before declaring ready.
    // When clipboard is enabled, "winClipboardProc - xcb_connect () returned and successfully opened"
    // directly proves VcXsrv's X11 TCP server is up without needing an intrusive TCP probe.
    const startTs = Date.now()
    const deadline = startTs + 15000
    let ready = false
    let resolvedHost = '127.0.0.1'
    while (Date.now() < deadline) {
      if (exitedEarly) break
      if (clipboardConnected && this.managedPid && this.isPidAlive(this.managedPid)) {
        // Give VcXsrv 300ms to settle and confirm it did not immediately exit
        await this.delay(300)
        if (!exitedEarly) {
          ready = true
          break
        }
      }
      const elapsed = Date.now() - startTs
      if (stderrSignaledReady || elapsed >= 1200) {
        const ipv4Ok = await probeTcpPort('127.0.0.1', port, 800)
        if (ipv4Ok && !exitedEarly) {
          resolvedHost = '127.0.0.1'
          ready = true
          break
        }
        const ipv6Ok = await probeTcpPort('::1', port, 400)
        if (ipv6Ok && !exitedEarly) {
          resolvedHost = '::1'
          ready = true
          break
        }
      }
      await this.delay(250)
    }

    if (!ready) {
      const stderrHint = recentStderr.length > 0 ? ` | last stderr: ${recentStderr[recentStderr.length - 1]}` : ''
      const reason = exitedEarly
        ? earlyExitDetail
        : `Port 127.0.0.1:${port} did not become ready within 15s.${stderrHint}`
      this.lastStartFailureAt = Date.now()
      this.state = 'error'
      this.lastError = reason
      this.log('error', `X Server startup failed: ${reason}`)
      this.stop(true)
      this.state = 'error'
      this.lastError = reason
      this.emitChange()
      if (!silent) {
        this.notifications.error(this.t('notifStartFailed', { err: reason }))
      }
      return false
    }

    const finalDisplayStr = `${resolvedHost === '::1' ? 'localhost' : '127.0.0.1'}:${displayNum}.0`
    this.activeDisplay = finalDisplayStr
    this.lastStartFailureAt = 0
    this.state = 'running'
    this.startedAt = Date.now()
    this.lastError = null
    this.writePidFile({
      pid: this.managedPid || 0,
      displayNumber: displayNum,
      display: finalDisplayStr,
      binaryPath: located.binaryPath,
      startedAt: this.startedAt,
    })
    this.syncTabbyDisplay(finalDisplayStr)
    this.startHealthCheck()
    this.log('info', `X Server is ready on ${finalDisplayStr} (TCP ${resolvedHost}:${port}, PID ${this.managedPid}).`)
    this.emitChange()

    if (!silent) {
      this.notifications.info(this.t('notifStarted', { display: displayStr }))
    }
    return true
  }

  stop(silent = false): void {
    this.stopHealthCheck()
    const pidToKill = this.child?.pid || this.managedPid
    const wasManaged = this.managedByPlugin

    if (this.child) {
      const c = this.child
      this.child = null
      try {
        c.kill()
      } catch {
        // ignore
      }
    }

    if (wasManaged && pidToKill && this.isPidAlive(pidToKill)) {
      this.forceKillPid(pidToKill)
    }

    this.managedPid = null
    this.managedByPlugin = false
    this.startedAt = null
    this.state = 'stopped'
    this.removePidFile()
    this.log('info', 'X Server stopped.')
    this.emitChange()

    if (!silent) {
      this.notifications.notice(this.t('notifStopped'))
    }
  }

  async restart(silent = false): Promise<boolean> {
    this.stop(true)
    await this.delay(350)
    return this.start(silent)
  }

  private cleanupOnExitSync(): void {
    if (this.shuttingDown) return
    this.shuttingDown = true
    if (!this.store.stopOnExit || !this.managedByPlugin) return

    const pid = this.child?.pid || this.managedPid
    if (this.child) {
      try {
        this.child.kill()
      } catch {
        // ignore
      }
      this.child = null
    }
    if (pid) {
      this.forceKillPid(pid)
    }
    this.removePidFile()
  }

  private forceKillPid(pid: number): void {
    if (!pid || pid <= 0) return
    try {
      if (process.platform === 'win32') {
        execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        })
      } else {
        process.kill(pid, 'SIGTERM')
      }
    } catch {
      // process may already have exited
    }
  }

  private isPidAlive(pid: number): boolean {
    if (!pid || pid <= 0) return false
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  private writePidFile(data: PidFileData): void {
    try {
      const pidPath = resolvePidFilePath(this.store.dataDir)
      fs.mkdirSync(path.dirname(pidPath), { recursive: true })
      fs.writeFileSync(pidPath, JSON.stringify(data, null, 2), 'utf8')
    } catch {
      // ignore non-fatal write error
    }
  }

  private removePidFile(): void {
    try {
      const pidPath = resolvePidFilePath(this.store.dataDir)
      if (fs.existsSync(pidPath)) {
        fs.unlinkSync(pidPath)
      }
    } catch {
      // ignore
    }
  }

  private startHealthCheck(): void {
    this.stopHealthCheck()
    this.healthTimer = setInterval(() => {
      void this.runHealthTick()
    }, 15000)
  }

  private stopHealthCheck(): void {
    if (this.healthTimer) {
      clearInterval(this.healthTimer)
      this.healthTimer = null
    }
  }

  private async runHealthTick(): Promise<void> {
    if (this.state === 'running') {
      // Use pure OS PID liveness check instead of opening/closing TCP sockets every 15s,
      // avoiding any unnecessary X11 client churn on VcXsrv.
      const alive = this.managedPid ? this.isPidAlive(this.managedPid) : Boolean(this.child)
      if (!alive) {
        this.log('warn', `Managed X Server (PID ${this.managedPid || 'unknown'}) is no longer running.`)
        this.state = 'stopped'
        this.managedPid = null
        this.managedByPlugin = false
        this.removePidFile()
        this.stopHealthCheck()
        this.emitChange()
      }
    } else if (this.state === 'external' && this.activePort) {
      const ok = await probeTcpPort('127.0.0.1', this.activePort, 500)
      if (!ok) {
        this.log('info', 'External X Server is no longer running.')
        this.state = 'stopped'
        this.stopHealthCheck()
        this.emitChange()
      }
    }
  }

  syncTabbyDisplay(displayStr: string): void {
    if (!this.store.autoSyncTabbyDisplay || !displayStr) return

    try {
      process.env.DISPLAY = displayStr
    } catch {
      // ignore read-only env
    }

    if (this.config?.store) {
      if (!this.config.store.ssh) {
        this.config.store.ssh = {}
      }
      if (this.config.store.ssh.x11Display !== displayStr) {
        this.config.store.ssh.x11Display = displayStr
        try {
          this.config.save()
        } catch {
          // ignore
        }
        this.log('info', `Synced Tabby ssh.x11Display & DISPLAY = ${displayStr}`)
      }
    }
  }

  getProfileKey(profile: any): string {
    if (!profile) return ''
    if (profile.id && typeof profile.id === 'string') return profile.id
    const host = profile.options?.host || ''
    const user = profile.options?.user || ''
    const port = profile.options?.port || 22
    if (host) return `ssh:${user}@${host}:${port}`
    return profile.name || ''
  }

  shouldEnableX11ForProfile(profileOrId?: any): boolean {
    const cfg = this.store
    const key = typeof profileOrId === 'string' ? profileOrId : this.getProfileKey(profileOrId)
    const policy: ProfileX11Policy = (key && cfg.profilePolicies[key]) || 'inherit'
    if (policy === 'enabled') return true
    if (policy === 'disabled') return false
    if (cfg.autoEnableSshX11) return true
    // Respect native Tabby profile X11 setting when policy is inherit
    if (typeof profileOrId === 'object' && profileOrId?.options?.x11 === true) {
      return true
    }
    return false
  }

  isX11EnabledForTab(tab: BaseTerminalTabComponent<any> | null): boolean {
    if (!tab?.profile) return false
    return this.shouldEnableX11ForProfile(tab.profile)
  }

  setProfilePolicy(profileId: string, policy: ProfileX11Policy): void {
    const cfg = this.store
    const next = { ...(cfg.profilePolicies || {}) }
    if (policy === 'inherit') {
      delete next[profileId]
    } else {
      next[profileId] = policy
    }
    // Reassign object reference so Tabby's ConfigProxy persists nested maps
    cfg.profilePolicies = next

    // Also sync saved Tabby SSH profile options.x11 when explicitly enabled/disabled
    const profiles = this.config?.store?.profiles
    if (Array.isArray(profiles)) {
      const target = profiles.find((p: any) => p?.type === 'ssh' && this.getProfileKey(p) === profileId)
      if (target) {
        if (!target.options) target.options = {}
        if (policy === 'enabled') target.options.x11 = true
        else if (policy === 'disabled') target.options.x11 = false
      }
    }

    this.save()
  }

  toggleX11ForTab(tab: BaseTerminalTabComponent<any>): boolean {
    const profile = tab.profile
    if (!profile) return false
    const key = this.getProfileKey(profile)
    const nextEnabled = !this.shouldEnableX11ForProfile(profile)
    const displayName = profile.name || tab.title || key || 'SSH'

    if (key) {
      this.setProfilePolicy(key, nextEnabled ? 'enabled' : 'disabled')
    }
    if (!profile.options) profile.options = {}
    profile.options.x11 = nextEnabled

    if (nextEnabled) {
      this.log('info', `Per-session X11 enabled for "${displayName}".`)
      this.notifications.info(this.t('notifSessionEnabled', { name: displayName }))
      if (this.store.startupMode !== 'manual') {
        void this.ensureRunning(false)
      }
    } else {
      this.log('info', `Per-session X11 disabled for "${displayName}".`)
      this.notifications.notice(this.t('notifSessionDisabled', { name: displayName }))
    }

    this.emitChange()
    return nextEnabled
  }

  applyX11ToAllSshProfiles(enabled: boolean): number {
    const profiles = this.config?.store?.profiles
    if (!Array.isArray(profiles)) return 0
    let updated = 0
    for (const p of profiles) {
      if (p?.type === 'ssh') {
        if (!p.options) p.options = {}
        p.options.x11 = enabled
        updated++
      }
    }
    this.config.save()
    this.emitChange()
    this.notifications.info(this.t('notifBatchUpdated', { count: updated }))
    this.log('info', `Batch updated options.x11=${enabled} on ${updated} saved SSH profile(s).`)
    return updated
  }

  getSavedSshProfiles(): Array<{ id: string; name: string; host: string; groupId: string; groupName: string; x11: boolean }> {
    const profiles = this.config?.store?.profiles
    if (!Array.isArray(profiles)) return []
    const groups = Array.isArray(this.config?.store?.groups) ? this.config.store.groups : []
    const groupMap = new Map<string, string>()
    for (const g of groups) {
      if (g?.id) {
        groupMap.set(g.id, g.name || g.id)
      }
    }
    return profiles
      .filter((p: any) => p?.type === 'ssh')
      .map((p: any, idx: number) => {
        const rawGroup = typeof p.group === 'string' ? p.group.trim() : ''
        const groupName = rawGroup ? (groupMap.get(rawGroup) || rawGroup) : ''
        return {
          id: this.getProfileKey(p) || `ssh-idx-${idx}`,
          name: p.name || p.options?.host || `SSH #${idx + 1}`,
          host: p.options?.host ? `${p.options?.user ? `${p.options.user}@` : ''}${p.options.host}` : '',
          groupId: rawGroup,
          groupName,
          x11: Boolean(p.options?.x11),
        }
      })
  }

  getEnabledSessionEntries(): Array<{ id: string; name: string; host: string; groupName: string }> {
    const saved = this.getSavedSshProfiles()
    const policies = this.store.profilePolicies || {}
    const result: Array<{ id: string; name: string; host: string; groupName: string }> = []
    const seen = new Set<string>()

    for (const p of saved) {
      const policy = policies[p.id]
      const isEnabled = policy === 'enabled' || (policy !== 'disabled' && p.x11)
      if (isEnabled) {
        seen.add(p.id)
        result.push({ id: p.id, name: p.name, host: p.host, groupName: p.groupName })
      }
    }

    // Also include ad-hoc / non-saved sessions enabled via tab right-click or toolbar
    for (const [id, policy] of Object.entries(policies)) {
      if (policy === 'enabled' && !seen.has(id)) {
        seen.add(id)
        result.push({
          id,
          name: id.startsWith('ssh:') ? id.slice(4) : id,
          host: '',
          groupName: '',
        })
      }
    }

    return result
  }

  clearAllEnabledSessions(): void {
    const cfg = this.store
    const next: Record<string, ProfileX11Policy> = {}
    for (const [id, pol] of Object.entries(cfg.profilePolicies || {})) {
      if (pol === 'disabled') next[id] = 'disabled'
    }
    cfg.profilePolicies = next

    const profiles = this.config?.store?.profiles
    if (Array.isArray(profiles)) {
      for (const p of profiles) {
        if (p?.type === 'ssh' && p.options?.x11) {
          p.options.x11 = false
        }
      }
    }
    this.save()
  }

  async probeCurrentEndpoint(): Promise<X11ProbeResult> {
    if (this.state === 'native' && process.platform !== 'win32') {
      const native = detectNativeDisplay()
      const start = Date.now()
      if (native.socketPath) {
        const ok = await probeUnixSocket(native.socketPath, 1000)
        return {
          reachable: ok,
          x11ProtocolValid: ok,
          accessDenied: false,
          endpoint: native.socketPath,
          latencyMs: Date.now() - start,
          detail: ok ? 'Native Unix X11 socket reachable' : 'Unix socket did not respond',
        }
      }
    }

    const port = this.activePort || (6000 + this.store.displayNumber)
    return probeX11TcpServer('127.0.0.1', port, 1500)
  }

  async importZip(zipPath: string, onProgress?: (p: ProvisionProgress) => void): Promise<string> {
    const wasRunning = this.managedByPlugin && this.isActive()
    if (wasRunning) this.stop(true)
    const bin = importLocalZipArchive(zipPath, this.store.dataDir, onProgress)
    this.log('info', `Imported portable X Server ZIP → ${bin}`)
    this.emitChange()
    if (wasRunning || this.store.startupMode === 'auto') {
      await this.start(true)
    }
    return bin
  }

  async importFolder(srcDir: string, onProgress?: (p: ProvisionProgress) => void): Promise<string> {
    const wasRunning = this.managedByPlugin && this.isActive()
    if (wasRunning) this.stop(true)
    const bin = importLocalDirectory(srcDir, this.store.dataDir, onProgress)
    this.log('info', `Imported portable X Server folder → ${bin}`)
    this.emitChange()
    if (wasRunning || this.store.startupMode === 'auto') {
      await this.start(true)
    }
    return bin
  }

  async downloadFromUrl(urlStr: string, onProgress?: (p: ProvisionProgress) => void): Promise<string> {
    const wasRunning = this.managedByPlugin && this.isActive()
    if (wasRunning) this.stop(true)
    const res = await downloadAndProvisionPortableArchive(urlStr, this.store.dataDir, onProgress, {
      proxyUrl: this.store.proxyUrl,
      expectedSha256: this.store.pinnedSha256,
    })
    this.log('info', `Downloaded & extracted portable X Server → ${res.binaryPath} (sha256=${res.sha256.slice(0, 12)}...)`)
    this.emitChange()
    if (wasRunning || this.store.startupMode === 'auto') {
      await this.start(true)
    }
    return res.binaryPath
  }

  cleanManagedRuntime(): void {
    if (this.managedByPlugin) {
      this.stop(true)
    }
    removeManagedRuntime(this.store.dataDir)
    this.log('info', 'Removed managed portable runtime directory.')
    this.notifications.notice(this.t('notifRemoved'))
    this.emitChange()
  }

  openDataFolder(): void {
    const dir = resolveDataDir(this.store.dataDir)
    fs.mkdirSync(dir, { recursive: true })
    if (this.platform?.openPath) {
      this.platform.openPath(dir)
    } else if (this.platform?.showItemInFolder) {
      this.platform.showItemInFolder(dir)
    }
  }

  openSettingsTab(): void {
    const existing = this.app.tabs.find(t => t instanceof SettingsTabComponent || t.constructor?.name === 'SettingsTabComponent') as SettingsTabComponent | undefined
    if (existing) {
      existing.activeTab = 'gui-hub'
      this.app.selectTab(existing)
      return
    }
    this.app.openNewTabRaw({
      type: SettingsTabComponent,
      inputs: { activeTab: 'gui-hub' },
    })
  }

  getActiveSshTerminal(): BaseTerminalTabComponent<any> | null {
    const active = this.app.activeTab
    if (!active) return null
    let leaf: BaseTabComponent | null = active
    if (active instanceof SplitTabComponent || typeof (active as any).getFocusedTab === 'function') {
      leaf = (active as SplitTabComponent).getFocusedTab()
    }
    if (!leaf) return null
    const term = leaf as BaseTerminalTabComponent<any>
    if (typeof term.sendInput !== 'function') return null
    const isSsh = term.profile?.type === 'ssh' || (term.constructor?.name || '').includes('SSH')
    return isSsh ? term : null
  }

  runRemoteDiagnostic(targetTab?: BaseTerminalTabComponent<any> | null): boolean {
    const term = targetTab || this.getActiveSshTerminal()
    if (!term) {
      this.notifications.error(this.t('notifNoSshTab'))
      return false
    }
    const cmd = [
      `printf '\\n=== Tabby GUI Hub X11 Diagnostic ===\\n'`,
      `printf 'DISPLAY        : %s\\n' "\${DISPLAY:-<NOT SET>}"`,
      `printf 'xauth          : %s\\n' "$(command -v xauth || echo 'MISSING (install xauth)')"`,
      `printf 'xclock / xeyes : %s / %s\\n' "$(command -v xclock || echo missing)" "$(command -v xeyes || echo missing)"`,
      `printf 'sshd X11       : %s\\n' "$(grep -Ei '^[[:space:]]*X11Forwarding' /etc/ssh/sshd_config 2>/dev/null | tail -n1 || echo 'check /etc/ssh/sshd_config')"`,
      `printf '====================================\\n'`,
    ].join('; ')
    term.sendInput(`${cmd}\r`)
    this.notifications.info(this.t('notifDiagSent'))
    return true
  }

  runQuickGuiTest(customCmd?: string): boolean {
    const term = this.getActiveSshTerminal()
    if (!term) {
      this.notifications.error(this.t('notifNoSshTab'))
      return false
    }
    const cmd = (customCmd || this.store.customTestCommand || 'xclock &').trim()
    term.sendInput(`${cmd}\r`)
    this.notifications.info(this.t('notifTestSent', { cmd }))
    return true
  }

  log(level: 'info' | 'warn' | 'error', message: string): void {
    const now = new Date()
    const time = [
      String(now.getHours()).padStart(2, '0'),
      String(now.getMinutes()).padStart(2, '0'),
      String(now.getSeconds()).padStart(2, '0'),
    ].join(':')

    this.logs.push({ time, level, message })
    if (this.logs.length > MAX_LOGS) {
      this.logs.splice(0, this.logs.length - MAX_LOGS)
    }
    this.emitChange()
  }

  private emitChange(): void {
    this.stateChanged$.next()
  }

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms))
  }
}

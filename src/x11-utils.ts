import * as fs from 'fs'
import * as net from 'net'
import * as os from 'os'
import * as path from 'path'
import { GuiHubConfig, X11ProbeResult } from './types'

const KNOWN_WIN_BINARIES = [
  'vcxsrv.exe',
  'xwin_mobax.exe',
  'xwin.exe',
  'xming.exe',
]

export function resolveDataDir(customDataDir?: string): string {
  const trimmed = (customDataDir || '').trim()
  if (trimmed) {
    if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
      return path.join(os.homedir(), trimmed.slice(2))
    }
    return path.resolve(trimmed)
  }
  return path.join(os.homedir(), '.config', 'tabby', 'gui-hub')
}

export function resolveManagedRuntimeDir(customDataDir?: string): string {
  return path.join(resolveDataDir(customDataDir), 'vcxsrv')
}

export function resolvePidFilePath(customDataDir?: string): string {
  return path.join(resolveDataDir(customDataDir), 'server.pid.json')
}

export function findXServerBinaryInDir(dir: string, maxDepth = 4): string | null {
  if (!dir || !fs.existsSync(dir)) return null
  try {
    const stat = fs.statSync(dir)
    if (stat.isFile()) return dir
  } catch {
    return null
  }

  const queue: Array<{ cur: string; depth: number }> = [{ cur: dir, depth: 0 }]
  const foundCandidates: string[] = []

  while (queue.length > 0) {
    const { cur, depth } = queue.shift()!
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      const full = path.join(cur, entry.name)
      if (entry.isFile()) {
        const lower = entry.name.toLowerCase()
        if (KNOWN_WIN_BINARIES.includes(lower)) {
          foundCandidates.push(full)
        }
      } else if (entry.isDirectory() && depth < maxDepth) {
        if (entry.name.startsWith('.') || entry.name === '_tmp') continue
        queue.push({ cur: full, depth: depth + 1 })
      }
    }
  }

  if (foundCandidates.length === 0) return null

  // Prefer vcxsrv.exe first, then XWin_MobaX.exe, then XWin.exe, then Xming.exe
  foundCandidates.sort((a, b) => {
    const ia = KNOWN_WIN_BINARIES.indexOf(path.basename(a).toLowerCase())
    const ib = KNOWN_WIN_BINARIES.indexOf(path.basename(b).toLowerCase())
    return ia - ib
  })
  return foundCandidates[0]
}

export function getCommonPortableSearchDirs(): string[] {
  const dirs: string[] = []
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    dirs.push(
      path.join(appData, 'tabby', 'gui-hub', 'vcxsrv'),
      path.join(os.homedir(), 'scoop', 'apps', 'vcxsrv', 'current'),
      path.join(localAppData, 'Programs', 'VcXsrv'),
      path.join(os.homedir(), 'PortableApps', 'VcXsrv'),
    )
    if (process.env.ProgramFiles) {
      dirs.push(path.join(process.env.ProgramFiles, 'VcXsrv'))
    }
  }
  return dirs
}

export function locateXServerBinary(
  customDataDir?: string,
  customBinaryPath?: string,
): { binaryPath: string | null; source: 'custom' | 'managed' | 'detected' | 'none' } {
  const trimmedCustom = (customBinaryPath || '').trim()
  if (trimmedCustom) {
    const resolved = trimmedCustom.startsWith('~/') || trimmedCustom.startsWith('~\\')
      ? path.join(os.homedir(), trimmedCustom.slice(2))
      : path.resolve(trimmedCustom)
    if (fs.existsSync(resolved)) {
      const stat = fs.statSync(resolved)
      if (stat.isFile()) {
        return { binaryPath: resolved, source: 'custom' }
      }
      const inCustomDir = findXServerBinaryInDir(resolved)
      if (inCustomDir) {
        return { binaryPath: inCustomDir, source: 'custom' }
      }
    }
  }

  const managedDir = resolveManagedRuntimeDir(customDataDir)
  const inManaged = findXServerBinaryInDir(managedDir)
  if (inManaged) {
    return { binaryPath: inManaged, source: 'managed' }
  }

  const dataDir = resolveDataDir(customDataDir)
  const inDataDir = findXServerBinaryInDir(dataDir, 2)
  if (inDataDir) {
    return { binaryPath: inDataDir, source: 'managed' }
  }

  for (const dir of getCommonPortableSearchDirs()) {
    const hit = findXServerBinaryInDir(dir, 2)
    if (hit) {
      return { binaryPath: hit, source: 'detected' }
    }
  }

  return { binaryPath: null, source: 'none' }
}

export function tokenizeArgs(raw: string): string[] {
  const result: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (quote) {
      if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (current) {
        result.push(current)
        current = ''
      }
    } else {
      current += ch
    }
  }
  if (current) result.push(current)
  return result
}

export function buildXServerArgs(cfg: GuiHubConfig, displayNumber: number, binaryPath: string): string[] {
  const baseName = path.basename(binaryPath).toLowerCase()
  const isVcXsrv = baseName.includes('vcxsrv')
  const args: string[] = [`:${displayNumber}`]

  if (cfg.windowMode === 'multiwindow') {
    args.push('-multiwindow')
  } else if (cfg.windowMode === 'rootless') {
    args.push('-rootless')
  } else if (cfg.windowMode === 'fullscreen') {
    args.push('-fullscreen')
  } else if (cfg.windowMode === 'single') {
    const size = /^\d{3,5}x\d{3,5}$/.test(cfg.singleWindowSize.trim())
      ? cfg.singleWindowSize.trim()
      : '1280x800'
    args.push('-screen', '0', size)
  }

  if (cfg.clipboard) {
    args.push('-clipboard')
  }
  if (cfg.nativeOpenGL && isVcXsrv) {
    args.push('-wgl')
  } else if (!cfg.nativeOpenGL && isVcXsrv) {
    args.push('-nowgl')
  }
  if (cfg.disableAccessControl) {
    args.push('-ac')
  }
  if (cfg.dpiAuto && isVcXsrv) {
    args.push('-dpi', 'auto')
  }
  if (cfg.hideTrayIcon && isVcXsrv) {
    args.push('-notrayicon')
  }

  if (isVcXsrv) {
    args.push('-listen', 'tcp')
  }

  // Prevent X server reset when the last client (or a TCP probe) disconnects,
  // which otherwise causes VcXsrv multiwindow + WGL to crash with
  // "winMultiWindowXMsgProc - another window manager is running. Exiting."
  args.push('-noreset')

  // Prevent annoying modal popup if another instance briefly holds the display
  args.push('-silent-dup-error')

  if (cfg.extraArgs && cfg.extraArgs.trim()) {
    args.push(...tokenizeArgs(cfg.extraArgs.trim()))
  }

  return args
}

export function probeTcpPort(host: string, port: number, timeoutMs = 800): Promise<boolean> {
  return new Promise(resolve => {
    const socket = net.createConnection({ host, port })
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

export function probeUnixSocket(socketPath: string, timeoutMs = 800): Promise<boolean> {
  return new Promise(resolve => {
    if (!fs.existsSync(socketPath)) {
      resolve(false)
      return
    }
    const socket = net.createConnection({ path: socketPath })
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

/**
 * Probes an X11 TCP endpoint with a real minimal X11R6 client handshake (12 bytes).
 * Distinguishes:
 * - X11 handshake Success (byte 0 == 1)
 * - X11 server alive but Access Control denied (byte 0 == 0, reason string follows)
 * - Port refused / timeout
 */
export function probeX11TcpServer(host: string, port: number, timeoutMs = 1500): Promise<X11ProbeResult> {
  const start = Date.now()
  const endpoint = `${host}:${port}`

  return new Promise(resolve => {
    const socket = net.createConnection({ host, port })
    let settled = false
    let connected = false

    const finish = (res: X11ProbeResult) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(res)
    }

    socket.setTimeout(timeoutMs)

    socket.once('connect', () => {
      connected = true
      // Little-endian ('l' = 0x6c), pad 0, major 11, minor 0, auth name len 0, auth data len 0, pad 0
      const handshake = Buffer.from([0x6c, 0x00, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0])
      socket.write(handshake)
    })

    socket.once('data', (chunk: Buffer) => {
      const latencyMs = Date.now() - start
      if (chunk.length > 0) {
        const statusByte = chunk[0]
        if (statusByte === 1) {
          finish({
            reachable: true,
            x11ProtocolValid: true,
            accessDenied: false,
            endpoint,
            latencyMs,
            detail: 'X11R6 handshake accepted',
          })
          return
        }
        if (statusByte === 0) {
          const reasonLen = chunk.length > 1 ? chunk[1] : 0
          const reason = reasonLen > 0 && chunk.length >= 8 + reasonLen
            ? chunk.subarray(8, 8 + reasonLen).toString('utf8').trim()
            : 'Authorization required'
          finish({
            reachable: true,
            x11ProtocolValid: true,
            accessDenied: true,
            endpoint,
            latencyMs,
            detail: reason,
          })
          return
        }
        if (statusByte === 2) {
          finish({
            reachable: true,
            x11ProtocolValid: true,
            accessDenied: true,
            endpoint,
            latencyMs,
            detail: 'X11 authentication required',
          })
          return
        }
      }
      finish({
        reachable: true,
        x11ProtocolValid: false,
        accessDenied: false,
        endpoint,
        latencyMs,
        detail: 'TCP port open',
      })
    })

    socket.once('timeout', () => {
      finish({
        reachable: connected,
        x11ProtocolValid: false,
        accessDenied: false,
        endpoint,
        latencyMs: Date.now() - start,
        detail: connected ? 'TCP connected (no handshake reply)' : 'Connection timed out',
      })
    })

    socket.once('error', (err: any) => {
      finish({
        reachable: false,
        x11ProtocolValid: false,
        accessDenied: false,
        endpoint,
        latencyMs: Date.now() - start,
        detail: err?.code || err?.message || 'Connection error',
      })
    })
  })
}

export async function findAvailableDisplay(startDisplay = 0, maxScan = 25): Promise<number> {
  const start = Math.max(0, Math.min(99, startDisplay))
  for (let offset = 0; offset < maxScan; offset++) {
    const candidate = start + offset
    const busy = await probeTcpPort('127.0.0.1', 6000 + candidate, 250)
    if (!busy) {
      return candidate
    }
  }
  return start
}

export function detectNativeDisplay(): { display: string | null; socketPath: string | null; displayNumber: number | null } {
  const envDisplay = (process.env.DISPLAY || '').trim()
  if (envDisplay) {
    const match = envDisplay.match(/:(\d+)(?:\.\d+)?$/)
    const num = match ? parseInt(match[1], 10) : null
    const socketPath = num !== null ? `/tmp/.X11-unix/X${num}` : null
    return { display: envDisplay, socketPath, displayNumber: num }
  }

  if (process.platform === 'linux' || process.platform === 'darwin') {
    for (let n = 0; n <= 10; n++) {
      const sock = `/tmp/.X11-unix/X${n}`
      if (fs.existsSync(sock)) {
        return { display: `:${n}`, socketPath: sock, displayNumber: n }
      }
    }
  }

  return { display: null, socketPath: null, displayNumber: null }
}

export function calcDirStats(dir: string): { fileCount: number; totalBytes: number } {
  if (!dir || !fs.existsSync(dir)) return { fileCount: 0, totalBytes: 0 }
  let fileCount = 0
  let totalBytes = 0

  const walk = (cur: string) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(cur, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile()) {
        fileCount++
        try {
          totalBytes += fs.statSync(full).size
        } catch {
          // ignore
        }
      }
    }
  }

  walk(dir)
  return { fileCount, totalBytes }
}

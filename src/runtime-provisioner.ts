import { execFileSync } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import { computeFileSha256, downloadFileWithSha256, fetchTextSecure } from './network'
import { InstalledManifest, ProvisionProgress, RuntimeInfo } from './types'
import {
  calcDirStats,
  detectNativeDisplay,
  findXServerBinaryInDir,
  locateXServerBinary,
  resolveDataDir,
  resolveManagedRuntimeDir,
} from './x11-utils'
import { extractZipFile } from './zip-extract'

const INSTALLED_MANIFEST_FILE = '.installed-manifest.json'
const SHA256_RE = /^[a-f0-9]{64}$/i

export interface PackageRuntimeMeta {
  repo: string
  tag: string
  asset: string
  manifest: string
  sha256: string
}

export interface RemoteRuntimeManifest {
  version: string
  asset: string
  sha256: string
  size?: number
  upstreamRepo?: string
  upstreamAsset?: string
  upstreamSha256?: string
  builtAt?: string
}

export interface AutoProvisionOptions {
  customDataDir?: string
  customDownloadUrl?: string
  enableMirrorFallback: boolean
  strictMirrorVerification: boolean
  mirrorPrefixes: string[]
  proxyUrl?: string
  pinnedSha256?: string
  /** Optional test/custom override for release metadata */
  runtimeMetaOverride?: PackageRuntimeMeta
  /** Optional test/custom override for GitHub base URL (defaults to https://github.com) */
  githubOriginOverride?: string
}

export interface AutoProvisionResult {
  binaryPath: string
  sha256: string
  version: string
  source: string
  trustLevel: InstalledManifest['trustLevel']
}

function copyDirectoryRecursive(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name)
    const destPath = path.join(dest, entry.name)
    if (entry.isDirectory()) {
      copyDirectoryRecursive(srcPath, destPath)
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath)
    }
  }
}

function findLocal7z(): string | null {
  const candidates: string[] = []
  if (process.platform === 'win32') {
    candidates.push(
      '7z.exe',
      '7za.exe',
      path.join(process.env.ProgramFiles || 'C:\\Program Files', '7-Zip', '7z.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', '7-Zip', '7z.exe'),
    )
  } else {
    candidates.push('7z', '7za')
  }

  for (const bin of candidates) {
    try {
      if (path.isAbsolute(bin) && !fs.existsSync(bin)) continue
      execFileSync(bin, ['-h'], { stdio: 'ignore', windowsHide: true })
      return bin
    } catch {
      // try next
    }
  }
  return null
}

function verifyPeHeader(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, 'r')
    const buf = Buffer.alloc(2)
    fs.readSync(fd, buf, 0, 2, 0)
    fs.closeSync(fd)
    // Windows PE executable starts with 'MZ' (0x4D 0x5A)
    return buf[0] === 0x4d && buf[1] === 0x5a
  } catch {
    return false
  }
}

export function normalizeHttpsMirrorPrefix(prefix: string): string | null {
  const trimmed = (prefix || '').trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    // Strict security rule: mirrors MUST use HTTPS to prevent plaintext MITM tampering
    if (parsed.protocol !== 'https:') return null
    return trimmed.endsWith('/') ? trimmed : `${trimmed}/`
  } catch {
    return null
  }
}

export function buildMirrorUrl(mirrorPrefix: string, canonicalGithubUrl: string): string | null {
  const normalized = normalizeHttpsMirrorPrefix(mirrorPrefix)
  if (!normalized) return null
  return `${normalized}${canonicalGithubUrl}`
}

export function readPackageRuntimeMeta(): PackageRuntimeMeta {
  const fallback: PackageRuntimeMeta = {
    repo: '',
    tag: 'runtime-vcxsrv-latest',
    asset: 'vcxsrv-portable-win64.zip',
    manifest: 'manifest.json',
    sha256: '',
  }

  const candidatePaths = [
    path.resolve(__dirname, '..', 'package.json'),
    path.resolve(__dirname, 'package.json'),
  ]

  for (const pkgPath of candidatePaths) {
    if (!fs.existsSync(pkgPath)) continue
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
      let repo = (pkg?.guiHubRuntime?.repo || '').trim()
      if (!repo && pkg?.repository?.url) {
        const match = String(pkg.repository.url).match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/i)
        if (match) repo = match[1]
      }
      if (repo.includes('your-github-username')) {
        repo = ''
      }
      const sha = (pkg?.guiHubRuntime?.sha256 || '').trim().toLowerCase()
      return {
        repo,
        tag: (pkg?.guiHubRuntime?.tag || fallback.tag).trim(),
        asset: (pkg?.guiHubRuntime?.asset || fallback.asset).trim(),
        manifest: (pkg?.guiHubRuntime?.manifest || fallback.manifest).trim(),
        sha256: SHA256_RE.test(sha) ? sha : '',
      }
    } catch {
      // try next
    }
  }
  return fallback
}

function parseRemoteManifest(rawText: string): RemoteRuntimeManifest | null {
  try {
    const obj = JSON.parse(rawText)
    const sha = typeof obj?.sha256 === 'string' ? obj.sha256.trim().toLowerCase() : ''
    if (!SHA256_RE.test(sha)) return null
    return {
      version: typeof obj?.version === 'string' ? obj.version.trim() : 'unknown',
      asset: typeof obj?.asset === 'string' ? obj.asset.trim() : 'vcxsrv-portable-win64.zip',
      sha256: sha,
      size: typeof obj?.size === 'number' ? obj.size : undefined,
      upstreamRepo: typeof obj?.upstreamRepo === 'string' ? obj.upstreamRepo : undefined,
      upstreamAsset: typeof obj?.upstreamAsset === 'string' ? obj.upstreamAsset : undefined,
      upstreamSha256: typeof obj?.upstreamSha256 === 'string' ? obj.upstreamSha256 : undefined,
      builtAt: typeof obj?.builtAt === 'string' ? obj.builtAt : undefined,
    }
  } catch {
    return null
  }
}

function writeInstalledManifest(managedDir: string, manifest: InstalledManifest): void {
  try {
    fs.writeFileSync(
      path.join(managedDir, INSTALLED_MANIFEST_FILE),
      JSON.stringify(manifest, null, 2) + '\n',
      'utf8',
    )
  } catch {
    // non-fatal
  }
}

export function readInstalledManifest(managedDir: string): InstalledManifest | null {
  try {
    const file = path.join(managedDir, INSTALLED_MANIFEST_FILE)
    if (!fs.existsSync(file)) return null
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (data && typeof data.sha256 === 'string') {
      return data as InstalledManifest
    }
  } catch {
    // ignore
  }
  return null
}

function finalizeStagingToManaged(stagingDir: string, managedDir: string): string {
  const binary = findXServerBinaryInDir(stagingDir, 4)
  if (!binary) {
    throw new Error(
      'No supported X Server executable (vcxsrv.exe, XWin_MobaX.exe, XWin.exe, or Xming.exe) was found in the archive.',
    )
  }

  if (binary.toLowerCase().endsWith('.exe') && !verifyPeHeader(binary)) {
    throw new Error(`Security check failed: ${path.basename(binary)} is not a valid Windows PE executable.`)
  }

  // Promote the directory containing the executable cleanly into managedDir
  const sourceRoot = path.dirname(binary)

  if (fs.existsSync(managedDir)) {
    fs.rmSync(managedDir, { recursive: true, force: true })
  }
  fs.mkdirSync(path.dirname(managedDir), { recursive: true })

  try {
    fs.renameSync(sourceRoot, managedDir)
  } catch {
    copyDirectoryRecursive(sourceRoot, managedDir)
  }

  const finalBin = findXServerBinaryInDir(managedDir, 2)
  if (!finalBin) {
    throw new Error('Runtime verification failed after moving extracted files.')
  }
  return finalBin
}

function extractArchiveFile(
  archivePath: string,
  stagingDir: string,
  onProgress?: (progress: ProvisionProgress) => void,
  sourceLabel?: string,
): void {
  const fd = fs.openSync(archivePath, 'r')
  const header = Buffer.alloc(4)
  fs.readSync(fd, header, 0, 4, 0)
  fs.closeSync(fd)

  const isZip = header[0] === 0x50 && header[1] === 0x4b
  const isExe = header[0] === 0x4d && header[1] === 0x5a

  if (isZip) {
    onProgress?.({ phase: 'extracting', percent: 75, detail: 'Extracting portable ZIP...', source: sourceLabel })
    extractZipFile(archivePath, stagingDir, (done, total, current) => {
      const pct = total > 0 ? Math.min(93, Math.round(75 + (done / total) * 18)) : 84
      onProgress?.({ phase: 'extracting', percent: pct, detail: current, source: sourceLabel })
    })
  } else if (isExe) {
    const sevenZip = findLocal7z()
    if (!sevenZip) {
      throw new Error(
        'Downloaded file is an .exe installer, not a .zip archive. Without executing installers, 7-Zip (7z.exe) is required to unpack it, or supply a portable .zip URL.',
      )
    }
    onProgress?.({
      phase: 'extracting',
      percent: 80,
      detail: 'Unpacking NSIS archive via 7-Zip (without executing installer)...',
      source: sourceLabel,
    })
    fs.mkdirSync(stagingDir, { recursive: true })
    execFileSync(sevenZip, ['x', '-y', `-o${stagingDir}`, archivePath], {
      stdio: 'ignore',
      windowsHide: true,
    })
  } else {
    throw new Error('Downloaded file is not a valid ZIP archive (possibly an HTML error page from a proxy).')
  }
}

export function inspectRuntime(customDataDir?: string, customBinaryPath?: string): RuntimeInfo {
  const dataDir = resolveDataDir(customDataDir)
  const managedDir = resolveManagedRuntimeDir(customDataDir)
  const installedManifest = readInstalledManifest(managedDir)

  if (process.platform !== 'win32') {
    const customCheck = customBinaryPath?.trim()
      ? locateXServerBinary(customDataDir, customBinaryPath)
      : { binaryPath: null, source: 'none' as const }
    if (customCheck.binaryPath) {
      const stats = calcDirStats(path.dirname(customCheck.binaryPath))
      return {
        installed: true,
        source: customCheck.source,
        dataDir,
        managedDir,
        binaryPath: customCheck.binaryPath,
        binaryName: path.basename(customCheck.binaryPath),
        fileCount: stats.fileCount,
        totalSizeMB: Math.round((stats.totalBytes / (1024 * 1024)) * 10) / 10,
        installedManifest,
      }
    }
    const native = detectNativeDisplay()
    return {
      installed: Boolean(native.display),
      source: native.display ? 'native' : 'none',
      dataDir,
      managedDir,
      binaryPath: native.socketPath || native.display,
      binaryName: native.display ? `Native (${native.display})` : null,
      fileCount: 0,
      totalSizeMB: 0,
      installedManifest: null,
    }
  }

  const located = locateXServerBinary(customDataDir, customBinaryPath)
  if (!located.binaryPath) {
    return {
      installed: false,
      source: 'none',
      dataDir,
      managedDir,
      binaryPath: null,
      binaryName: null,
      fileCount: 0,
      totalSizeMB: 0,
      installedManifest: null,
    }
  }

  const stats = calcDirStats(path.dirname(located.binaryPath))
  return {
    installed: true,
    source: located.source,
    dataDir,
    managedDir,
    binaryPath: located.binaryPath,
    binaryName: path.basename(located.binaryPath),
    fileCount: stats.fileCount,
    totalSizeMB: Math.round((stats.totalBytes / (1024 * 1024)) * 10) / 10,
    installedManifest: located.source === 'managed' ? installedManifest : null,
  }
}

export function importLocalZipArchive(
  zipPath: string,
  customDataDir?: string,
  onProgress?: (progress: ProvisionProgress) => void,
): string {
  if (!fs.existsSync(zipPath)) {
    throw new Error(`File not found: ${zipPath}`)
  }

  const dataDir = resolveDataDir(customDataDir)
  const managedDir = resolveManagedRuntimeDir(customDataDir)
  const stagingDir = path.join(dataDir, '_tmp', `extract-${Date.now()}`)

  try {
    onProgress?.({ phase: 'extracting', percent: 10, detail: path.basename(zipPath), source: 'Local ZIP' })
    const sha256 = computeFileSha256(zipPath)
    extractZipFile(zipPath, stagingDir, (done, total, current) => {
      const pct = total > 0 ? Math.min(90, Math.round(10 + (done / total) * 80)) : 50
      onProgress?.({ phase: 'extracting', percent: pct, detail: current, source: 'Local ZIP' })
    })

    onProgress?.({ phase: 'verifying', percent: 95, detail: 'Verifying X Server binary...', source: 'Local ZIP' })
    const finalBin = finalizeStagingToManaged(stagingDir, managedDir)
    writeInstalledManifest(managedDir, {
      version: 'local-import',
      sha256,
      source: `Local ZIP (${path.basename(zipPath)})`,
      trustLevel: 'manual',
      installedAt: new Date().toISOString(),
    })
    onProgress?.({ phase: 'done', percent: 100, detail: path.basename(finalBin), source: 'Local ZIP' })
    return finalBin
  } finally {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
}

export function importLocalDirectory(
  srcDir: string,
  customDataDir?: string,
  onProgress?: (progress: ProvisionProgress) => void,
): string {
  if (!fs.existsSync(srcDir)) {
    throw new Error(`Directory not found: ${srcDir}`)
  }

  const binary = findXServerBinaryInDir(srcDir, 4)
  if (!binary) {
    throw new Error(
      'No supported X Server executable (vcxsrv.exe, XWin_MobaX.exe, XWin.exe, or Xming.exe) found in selected folder.',
    )
  }

  const managedDir = resolveManagedRuntimeDir(customDataDir)
  const sourceRoot = path.dirname(binary)

  if (path.resolve(sourceRoot) === path.resolve(managedDir)) {
    onProgress?.({ phase: 'done', percent: 100, detail: path.basename(binary), source: 'Local Folder' })
    return binary
  }

  onProgress?.({ phase: 'extracting', percent: 30, detail: 'Copying portable X Server files...', source: 'Local Folder' })
  if (fs.existsSync(managedDir)) {
    fs.rmSync(managedDir, { recursive: true, force: true })
  }
  copyDirectoryRecursive(sourceRoot, managedDir)

  onProgress?.({ phase: 'verifying', percent: 95, detail: 'Verifying files...', source: 'Local Folder' })
  const finalBin = findXServerBinaryInDir(managedDir, 2)
  if (!finalBin) {
    throw new Error('Failed to verify X Server executable after copying.')
  }
  writeInstalledManifest(managedDir, {
    version: 'local-folder',
    sha256: computeFileSha256(finalBin),
    source: 'Local Folder',
    trustLevel: 'manual',
    installedAt: new Date().toISOString(),
  })
  onProgress?.({ phase: 'done', percent: 100, detail: path.basename(finalBin), source: 'Local Folder' })
  return finalBin
}

/**
 * Direct custom URL download (e.g., corporate intranet mirror), with optional pinned SHA-256 verification.
 */
export async function downloadAndProvisionPortableArchive(
  urlStr: string,
  customDataDir?: string,
  onProgress?: (progress: ProvisionProgress) => void,
  opts?: { proxyUrl?: string; expectedSha256?: string },
): Promise<AutoProvisionResult> {
  const trimmed = (urlStr || '').trim()
  if (!trimmed) {
    throw new Error('Please enter a portable .zip download URL first.')
  }

  const expectedSha = (opts?.expectedSha256 || '').trim().toLowerCase()
  const dataDir = resolveDataDir(customDataDir)
  const managedDir = resolveManagedRuntimeDir(customDataDir)
  const tmpDir = path.join(dataDir, '_tmp', `dl-${Date.now()}`)
  const tmpFile = path.join(tmpDir, 'archive.bin')
  const stagingDir = path.join(tmpDir, 'extracted')

  try {
    onProgress?.({ phase: 'downloading', percent: 5, detail: trimmed, source: 'Custom URL' })
    const dl = await downloadFileWithSha256(trimmed, tmpFile, {
      proxyUrl: opts?.proxyUrl,
      requireHttps: false, // allow corporate intranet http:// if user explicitly pasted it
      onProgress: (downloaded, total) => {
        const mb = (downloaded / (1024 * 1024)).toFixed(1)
        const pct = total > 0 ? Math.min(68, Math.round(5 + (downloaded / total) * 63)) : 35
        const detail = total > 0 ? `${mb} MB / ${(total / (1024 * 1024)).toFixed(1)} MB` : `${mb} MB`
        onProgress?.({ phase: 'downloading', percent: pct, detail, source: 'Custom URL' })
      },
    })

    onProgress?.({ phase: 'verifying', percent: 72, detail: 'Verifying SHA-256 integrity...', source: 'Custom URL' })
    if (expectedSha && SHA256_RE.test(expectedSha) && dl.sha256 !== expectedSha) {
      throw new Error(`Security error: SHA-256 mismatch! Expected ${expectedSha}, got ${dl.sha256}.`)
    }

    extractArchiveFile(tmpFile, stagingDir, onProgress, 'Custom URL')

    onProgress?.({ phase: 'verifying', percent: 96, detail: 'Verifying X Server binary...', source: 'Custom URL' })
    const finalBin = finalizeStagingToManaged(stagingDir, managedDir)
    const trustLevel: InstalledManifest['trustLevel'] = expectedSha ? 'pinned' : 'manual'
    writeInstalledManifest(managedDir, {
      version: 'custom-url',
      sha256: dl.sha256,
      source: 'Custom URL',
      trustLevel,
      installedAt: new Date().toISOString(),
    })
    onProgress?.({ phase: 'done', percent: 100, detail: path.basename(finalBin), source: 'Custom URL' })
    return {
      binaryPath: finalBin,
      sha256: dl.sha256,
      version: 'custom-url',
      source: 'Custom URL',
      trustLevel,
    }
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
}

/**
 * Automatic silent provisioning:
 * 1. Tries GitHub direct release first (HTTPS).
 * 2. If GitHub direct fails and mirror fallback is enabled, fails over to HTTPS-only mirrors.
 * 3. Enforces cryptographic SHA-256 verification before extracting:
 *    - Priority A: Pinned SHA-256 (zero-trust mirrors)
 *    - Priority B: SHA-256 from GitHub Direct manifest.json
 *    - Priority C: 2-independent-HTTPS-mirror manifest consensus (when strictMirrorVerification is enabled)
 */
export async function autoProvisionPortableRuntime(
  opts: AutoProvisionOptions,
  onProgress?: (progress: ProvisionProgress) => void,
  onLog?: (level: 'info' | 'warn' | 'error', msg: string) => void,
): Promise<AutoProvisionResult> {
  const customUrl = (opts.customDownloadUrl || '').trim()
  const pkgMeta = opts.runtimeMetaOverride || readPackageRuntimeMeta()
  const pinnedSha = (opts.pinnedSha256 || '').trim().toLowerCase() || pkgMeta.sha256

  if (customUrl) {
    onLog?.('info', `Auto-provisioning from configured custom URL: ${customUrl}`)
    return downloadAndProvisionPortableArchive(customUrl, opts.customDataDir, onProgress, {
      proxyUrl: opts.proxyUrl,
      expectedSha256: pinnedSha,
    })
  }

  if (!pkgMeta.repo) {
    throw new Error(
      'GitHub runtime repository is not configured in package.json (run `npm run apply:env` or set a custom portable .zip URL in Settings).',
    )
  }

  const githubOrigin = (opts.githubOriginOverride || 'https://github.com').replace(/\/+$/, '')
  const requireHttpsForOrigin = githubOrigin.startsWith('https://')
  const baseReleaseUrl = `${githubOrigin}/${pkgMeta.repo}/releases/download/${pkgMeta.tag}`
  const directManifestUrl = `${baseReleaseUrl}/${pkgMeta.manifest}`
  const directAssetUrl = `${baseReleaseUrl}/${pkgMeta.asset}`

  const validMirrors: Array<{ prefix: string; host: string }> = []
  if (opts.enableMirrorFallback && Array.isArray(opts.mirrorPrefixes)) {
    const seenHosts = new Set<string>()
    for (const rawPrefix of opts.mirrorPrefixes) {
      const normalized = normalizeHttpsMirrorPrefix(rawPrefix)
      if (!normalized) {
        if (rawPrefix.trim()) {
          onLog?.('warn', `Skipped unsafe/non-HTTPS mirror prefix: ${rawPrefix}`)
        }
        continue
      }
      const host = new URL(normalized).hostname.toLowerCase()
      if (!seenHosts.has(host)) {
        seenHosts.add(host)
        validMirrors.push({ prefix: normalized, host })
      }
    }
  }

  // Step 1: Resolve trusted SHA-256 & version metadata (GitHub Direct first!)
  onProgress?.({ phase: 'checking', percent: 3, detail: 'Checking GitHub Direct manifest...', source: 'GitHub Direct' })
  let trustedSha256: string | null = SHA256_RE.test(pinnedSha) ? pinnedSha : null
  let trustLevel: InstalledManifest['trustLevel'] = trustedSha256 ? 'pinned' : 'github-direct'
  let resolvedVersion = pkgMeta.tag
  let githubDirectReachable = false

  try {
    const text = await fetchTextSecure(directManifestUrl, {
      proxyUrl: opts.proxyUrl,
      requireHttps: requireHttpsForOrigin,
      connectTimeoutMs: 8000,
      idleTimeoutMs: 12000,
    })
    const manifest = parseRemoteManifest(text)
    if (manifest) {
      githubDirectReachable = true
      resolvedVersion = manifest.version || resolvedVersion
      if (trustedSha256 && trustedSha256 !== manifest.sha256) {
        onLog?.('warn', `GitHub manifest SHA-256 differs from pinned SHA-256; enforcing pinned SHA-256.`)
      } else if (!trustedSha256) {
        trustedSha256 = manifest.sha256
        trustLevel = 'github-direct'
      }
      onLog?.('info', `Verified manifest from GitHub Direct (v${resolvedVersion}, sha256=${trustedSha256.slice(0, 12)}...).`)
    } else {
      onLog?.('warn', 'GitHub Direct manifest.json was not valid JSON with sha256.')
    }
  } catch (err: any) {
    onLog?.('warn', `GitHub Direct manifest unreachable (${err?.message || err}); will try safe HTTPS mirror failover.`)
  }

  // If no pinned SHA-256 and GitHub Direct manifest was unreachable, collect manifest votes from HTTPS mirrors
  if (!trustedSha256 && validMirrors.length > 0) {
    const votes = new Map<string, { hosts: string[]; version: string }>()
    for (const mirror of validMirrors) {
      const mirroredManifestUrl = buildMirrorUrl(mirror.prefix, directManifestUrl)
      if (!mirroredManifestUrl) continue
      onProgress?.({
        phase: 'checking',
        percent: 6,
        detail: `Checking manifest via HTTPS mirror (${mirror.host})...`,
        source: `Mirror (${mirror.host})`,
      })
      try {
        const text = await fetchTextSecure(mirroredManifestUrl, {
          proxyUrl: opts.proxyUrl,
          requireHttps: true,
          connectTimeoutMs: 8000,
          idleTimeoutMs: 12000,
        })
        const manifest = parseRemoteManifest(text)
        if (!manifest) {
          onLog?.('warn', `Mirror ${mirror.host} returned invalid manifest.json; ignored.`)
          continue
        }
        const entry = votes.get(manifest.sha256) || { hosts: [], version: manifest.version }
        entry.hosts.push(mirror.host)
        votes.set(manifest.sha256, entry)
        onLog?.('info', `Mirror ${mirror.host} manifest sha256=${manifest.sha256.slice(0, 12)}... (v${manifest.version})`)
      } catch (err: any) {
        onLog?.('warn', `Mirror ${mirror.host} manifest failed: ${err?.message || err}`)
      }
    }

    // Pick hash with highest distinct-host agreement
    let bestSha: string | null = null
    let bestCount = 0
    let bestVersion = resolvedVersion
    for (const [sha, info] of votes.entries()) {
      if (info.hosts.length > bestCount) {
        bestCount = info.hosts.length
        bestSha = sha
        bestVersion = info.version
      }
    }

    if (bestSha && bestCount >= 2) {
      trustedSha256 = bestSha
      trustLevel = 'mirror-consensus'
      resolvedVersion = bestVersion
      onLog?.('info', `Multi-mirror SHA-256 consensus reached (${bestCount} independent HTTPS mirrors agreed).`)
    } else if (bestSha && !opts.strictMirrorVerification) {
      trustedSha256 = bestSha
      trustLevel = 'mirror-single'
      resolvedVersion = bestVersion
      onLog?.('warn', 'Using single-mirror SHA-256 (strictMirrorVerification is disabled).')
    } else if (opts.strictMirrorVerification) {
      throw new Error(
        'Security refusal: GitHub Direct was unreachable and fewer than 2 independent HTTPS mirrors agreed on SHA-256. Configure a proxy, set a pinned SHA-256, or import a local portable .zip.',
      )
    }
  }

  if (!trustedSha256) {
    throw new Error(
      'Unable to obtain a verified SHA-256 manifest from GitHub Direct or HTTPS mirrors. Ensure the repository has published the `runtime-vcxsrv-latest` release, or import a local portable .zip.',
    )
  }

  // Step 2: Build candidate asset URLs — ALWAYS GitHub Direct first, then HTTPS mirrors!
  const candidates: Array<{ label: string; url: string; requireHttps: boolean }> = [
    { label: 'GitHub Direct', url: directAssetUrl, requireHttps: requireHttpsForOrigin },
  ]
  for (const mirror of validMirrors) {
    const mirroredAssetUrl = buildMirrorUrl(mirror.prefix, directAssetUrl)
    if (mirroredAssetUrl) {
      candidates.push({
        label: `Mirror (${mirror.host})`,
        url: mirroredAssetUrl,
        requireHttps: true,
      })
    }
  }

  // If GitHub direct manifest failed quickly, still try GitHub Direct asset first (as requested),
  // with fast connect timeout (10s) so failover to mirrors is prompt.
  const dataDir = resolveDataDir(opts.customDataDir)
  const managedDir = resolveManagedRuntimeDir(opts.customDataDir)
  const errors: string[] = []

  for (const candidate of candidates) {
    const tmpDir = path.join(dataDir, '_tmp', `auto-${Date.now()}`)
    const tmpFile = path.join(tmpDir, 'vcxsrv-portable.zip')
    const stagingDir = path.join(tmpDir, 'extracted')

    try {
      onLog?.('info', `Downloading portable VcXsrv from ${candidate.label}...`)
      onProgress?.({
        phase: 'downloading',
        percent: 10,
        detail: `Connecting to ${candidate.label}...`,
        source: candidate.label,
      })

      const dl = await downloadFileWithSha256(candidate.url, tmpFile, {
        proxyUrl: opts.proxyUrl,
        requireHttps: candidate.requireHttps,
        connectTimeoutMs: githubDirectReachable || candidate.label !== 'GitHub Direct' ? 12000 : 8000,
        idleTimeoutMs: 25000,
        onProgress: (downloaded, total) => {
          const mb = (downloaded / (1024 * 1024)).toFixed(1)
          const pct = total > 0 ? Math.min(70, Math.round(10 + (downloaded / total) * 60)) : 40
          const detail = total > 0 ? `${mb} MB / ${(total / (1024 * 1024)).toFixed(1)} MB` : `${mb} MB`
          onProgress?.({ phase: 'downloading', percent: pct, detail, source: candidate.label })
        },
      })

      onProgress?.({
        phase: 'verifying',
        percent: 72,
        detail: 'Verifying SHA-256 signature...',
        source: candidate.label,
      })

      if (dl.sha256 !== trustedSha256) {
        throw new Error(
          `[SECURITY] SHA-256 mismatch from ${candidate.label}! Expected ${trustedSha256}, got ${dl.sha256} — rejected.`,
        )
      }

      onLog?.('info', `SHA-256 verified OK (${dl.sha256.slice(0, 16)}...) from ${candidate.label}.`)
      extractArchiveFile(tmpFile, stagingDir, onProgress, candidate.label)

      onProgress?.({
        phase: 'verifying',
        percent: 96,
        detail: 'Validating PE executable...',
        source: candidate.label,
      })
      const finalBin = finalizeStagingToManaged(stagingDir, managedDir)

      const finalTrustLevel: InstalledManifest['trustLevel'] =
        trustLevel === 'pinned'
          ? 'pinned'
          : candidate.label === 'GitHub Direct'
            ? 'github-direct'
            : trustLevel

      writeInstalledManifest(managedDir, {
        version: resolvedVersion,
        sha256: dl.sha256,
        source: candidate.label,
        trustLevel: finalTrustLevel,
        installedAt: new Date().toISOString(),
      })

      onProgress?.({
        phase: 'done',
        percent: 100,
        detail: `${path.basename(finalBin)} (${candidate.label})`,
        source: candidate.label,
      })
      return {
        binaryPath: finalBin,
        sha256: dl.sha256,
        version: resolvedVersion,
        source: candidate.label,
        trustLevel: finalTrustLevel,
      }
    } catch (err: any) {
      const msg = err?.message || String(err)
      errors.push(`${candidate.label}: ${msg}`)
      onLog?.('warn', `Source ${candidate.label} failed: ${msg}`)
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      } catch {
        // ignore cleanup
      }
    }
  }

  throw new Error(`All download sources failed.\n${errors.join('\n')}`)
}

export function removeManagedRuntime(customDataDir?: string): void {
  const managedDir = resolveManagedRuntimeDir(customDataDir)
  if (fs.existsSync(managedDir)) {
    fs.rmSync(managedDir, { recursive: true, force: true })
  }
}

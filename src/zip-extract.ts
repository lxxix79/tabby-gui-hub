import * as fs from 'fs'
import * as path from 'path'
import * as zlib from 'zlib'

interface ZipEntry {
  name: string
  compressionMethod: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
  isDirectory: boolean
}

const EOCD_SIG = 0x06054b50
const CENTRAL_DIR_SIG = 0x02014b50
const LOCAL_HEADER_SIG = 0x04034b50

function findEocdOffset(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 65557)
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      return i
    }
  }
  return -1
}

function parseCentralDirectory(buf: Buffer): ZipEntry[] {
  const eocdOffset = findEocdOffset(buf)
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP archive: End of Central Directory record not found.')
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10)
  const centralDirSize = buf.readUInt32LE(eocdOffset + 12)
  const centralDirOffset = buf.readUInt32LE(eocdOffset + 16)

  if (centralDirOffset + centralDirSize > buf.length) {
    throw new Error('Invalid ZIP archive: Central Directory out of bounds.')
  }

  const entries: ZipEntry[] = []
  let offset = centralDirOffset

  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== CENTRAL_DIR_SIG) {
      throw new Error(`Invalid ZIP archive: Corrupt Central Directory header at entry ${i}.`)
    }

    const flags = buf.readUInt16LE(offset + 8)
    const compressionMethod = buf.readUInt16LE(offset + 10)
    const compressedSize = buf.readUInt32LE(offset + 20)
    const uncompressedSize = buf.readUInt32LE(offset + 24)
    const nameLen = buf.readUInt16LE(offset + 28)
    const extraLen = buf.readUInt16LE(offset + 30)
    const commentLen = buf.readUInt16LE(offset + 32)
    const localHeaderOffset = buf.readUInt32LE(offset + 42)

    const nameStart = offset + 46
    const nameBuf = buf.subarray(nameStart, nameStart + nameLen)
    // Bit 11 indicates UTF-8 filename encoding
    const rawName = (flags & 0x0800) ? nameBuf.toString('utf8') : nameBuf.toString('utf8')
    const normalizedName = rawName.replace(/\\/g, '/').replace(/^\/+/, '')

    entries.push({
      name: normalizedName,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      isDirectory: normalizedName.endsWith('/'),
    })

    offset = nameStart + nameLen + extraLen + commentLen
  }

  return entries
}

function detectCommonRootPrefix(entries: ZipEntry[]): string {
  const nonEmpty = entries.filter(e => e.name && !e.name.startsWith('__MACOSX/'))
  if (nonEmpty.length === 0) return ''
  const firstParts = new Set<string>()
  let hasRootFile = false

  for (const e of nonEmpty) {
    const trimmed = e.name.replace(/\/+$/, '')
    const slashIdx = trimmed.indexOf('/')
    if (slashIdx < 0) {
      if (!e.isDirectory) {
        hasRootFile = true
        break
      }
      firstParts.add(trimmed)
    } else {
      firstParts.add(trimmed.slice(0, slashIdx))
    }
  }

  if (!hasRootFile && firstParts.size === 1) {
    const root = Array.from(firstParts)[0]
    return `${root}/`
  }
  return ''
}

export interface ExtractZipResult {
  extractedFiles: number
  extractedBytes: number
}

/**
 * Pure Node.js ZIP extractor using built-in zlib (supports Store & Deflate).
 * Protects against Zip-Slip path traversal and strips redundant single root folder.
 */
export function extractZipBuffer(
  buf: Buffer,
  destDir: string,
  onProgress?: (done: number, total: number, currentFile: string) => void,
): ExtractZipResult {
  const entries = parseCentralDirectory(buf)
  const commonPrefix = detectCommonRootPrefix(entries)
  const resolvedDest = path.resolve(destDir)
  fs.mkdirSync(resolvedDest, { recursive: true })

  let extractedFiles = 0
  let extractedBytes = 0
  const total = entries.length

  for (let i = 0; i < total; i++) {
    const entry = entries[i]
    if (!entry.name || entry.name.startsWith('__MACOSX/')) continue

    let relName = entry.name
    if (commonPrefix && relName.startsWith(commonPrefix)) {
      relName = relName.slice(commonPrefix.length)
    }
    if (!relName) continue

    const targetPath = path.resolve(resolvedDest, relName)
    if (targetPath !== resolvedDest && !targetPath.startsWith(resolvedDest + path.sep)) {
      throw new Error(`Security error: ZIP entry attempts path traversal: ${entry.name}`)
    }

    if (entry.isDirectory) {
      fs.mkdirSync(targetPath, { recursive: true })
      continue
    }

    if (
      entry.localHeaderOffset + 30 > buf.length ||
      buf.readUInt32LE(entry.localHeaderOffset) !== LOCAL_HEADER_SIG
    ) {
      throw new Error(`Invalid ZIP archive: Missing local file header for ${entry.name}`)
    }

    const localNameLen = buf.readUInt16LE(entry.localHeaderOffset + 26)
    const localExtraLen = buf.readUInt16LE(entry.localHeaderOffset + 28)
    const dataStart = entry.localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + entry.compressedSize

    if (dataEnd > buf.length) {
      throw new Error(`Invalid ZIP archive: Truncated entry data for ${entry.name}`)
    }

    const rawSlice = buf.subarray(dataStart, dataEnd)
    let fileContent: Buffer
    if (entry.compressionMethod === 0) {
      fileContent = rawSlice
    } else if (entry.compressionMethod === 8) {
      fileContent = zlib.inflateRawSync(rawSlice)
    } else {
      throw new Error(`Unsupported ZIP compression method (${entry.compressionMethod}) for ${entry.name}`)
    }

    fs.mkdirSync(path.dirname(targetPath), { recursive: true })
    fs.writeFileSync(targetPath, fileContent)
    extractedFiles++
    extractedBytes += fileContent.length

    if (onProgress && (i % 15 === 0 || i === total - 1)) {
      onProgress(i + 1, total, relName)
    }
  }

  return { extractedFiles, extractedBytes }
}

export function extractZipFile(
  zipPath: string,
  destDir: string,
  onProgress?: (done: number, total: number, currentFile: string) => void,
): ExtractZipResult {
  const buf = fs.readFileSync(zipPath)
  return extractZipBuffer(buf, destDir, onProgress)
}

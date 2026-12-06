import * as crypto from 'crypto'
import * as fs from 'fs'
import * as http from 'http'
import * as https from 'https'
import * as path from 'path'
import * as tls from 'tls'

export interface HttpFetchOptions {
  proxyUrl?: string
  connectTimeoutMs?: number
  idleTimeoutMs?: number
  maxBytes?: number
  requireHttps?: boolean
  maxRedirects?: number
  onProgress?: (downloaded: number, total: number) => void
}

export interface DownloadResult {
  sha256: string
  bytes: number
  finalUrl: string
  contentType: string
}

const DEFAULT_CONNECT_TIMEOUT = 10000
const DEFAULT_IDLE_TIMEOUT = 25000
const DEFAULT_MAX_BYTES = 150 * 1024 * 1024 // 150 MB safety cap

function resolveProxyForUrl(targetUrl: URL, explicitProxy?: string): URL | null {
  const manual = (explicitProxy || '').trim()
  let raw = manual
  if (!raw) {
    const noProxy = (process.env.NO_PROXY || process.env.no_proxy || '').trim()
    if (noProxy) {
      const host = targetUrl.hostname.toLowerCase()
      const entries = noProxy.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
      for (const entry of entries) {
        if (entry === '*') return null
        const clean = entry.startsWith('.') ? entry.slice(1) : entry
        if (host === clean || host.endsWith(`.${clean}`)) return null
      }
    }
    raw = targetUrl.protocol === 'https:'
      ? (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '').trim()
      : (process.env.HTTP_PROXY || process.env.http_proxy || '').trim()
  }
  if (!raw) return null
  try {
    const withProto = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`
    const parsed = new URL(withProto)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed
  } catch {
    return null
  }
}

function createHttpsProxySocket(
  proxyUrl: URL,
  targetHost: string,
  targetPort: number,
  timeoutMs: number,
): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const proxyPort = proxyUrl.port
      ? parseInt(proxyUrl.port, 10)
      : (proxyUrl.protocol === 'https:' ? 443 : 80)

    const headers: Record<string, string> = {
      Host: `${targetHost}:${targetPort}`,
      'User-Agent': 'tabby-gui-hub/1.1',
    }
    if (proxyUrl.username || proxyUrl.password) {
      const creds = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`
      headers['Proxy-Authorization'] = `Basic ${Buffer.from(creds).toString('base64')}`
    }

    const transport = proxyUrl.protocol === 'https:' ? https : http
    const connectReq = transport.request({
      host: proxyUrl.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers,
      timeout: timeoutMs,
    })

    let settled = false
    const fail = (err: Error) => {
      if (settled) return
      settled = true
      connectReq.destroy()
      reject(err)
    }

    connectReq.once('timeout', () => fail(new Error(`Proxy CONNECT timed out (${timeoutMs}ms)`)))
    connectReq.once('error', err => fail(err))

    connectReq.once('connect', (res, socket) => {
      if (settled) {
        socket.destroy()
        return
      }
      if (res.statusCode !== 200) {
        socket.destroy()
        fail(new Error(`Proxy CONNECT rejected with HTTP ${res.statusCode}`))
        return
      }

      const tlsSock = tls.connect({
        socket,
        servername: targetHost,
        rejectUnauthorized: true,
      })

      tlsSock.once('secureConnect', () => {
        if (settled) {
          tlsSock.destroy()
          return
        }
        settled = true
        resolve(tlsSock)
      })

      tlsSock.once('error', err => fail(err))
    })

    connectReq.end()
  })
}

async function openResponse(
  urlStr: string,
  opts: HttpFetchOptions,
  redirectsLeft: number,
): Promise<{ res: http.IncomingMessage; finalUrl: string }> {
  let parsed: URL
  try {
    parsed = new URL(urlStr)
  } catch {
    throw new Error(`Invalid URL: ${urlStr}`)
  }

  if (opts.requireHttps && parsed.protocol !== 'https:') {
    throw new Error(`Security policy requires HTTPS URL, rejected: ${urlStr}`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`)
  }

  const connectTimeout = opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT
  const proxyUrl = resolveProxyForUrl(parsed, opts.proxyUrl)

  const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
    let settled = false
    const finishErr = (err: Error) => {
      if (settled) return
      settled = true
      reject(err)
    }

    const handleRes = (res: http.IncomingMessage) => {
      if (settled) {
        res.resume()
        return
      }
      settled = true
      resolve(res)
    }

    if (proxyUrl && parsed.protocol === 'https:') {
      const targetPort = parsed.port ? parseInt(parsed.port, 10) : 443
      createHttpsProxySocket(proxyUrl, parsed.hostname, targetPort, connectTimeout)
        .then(tlsSock => {
          const req = https.request(
            {
              host: parsed.hostname,
              port: targetPort,
              path: parsed.pathname + parsed.search,
              method: 'GET',
              createConnection: () => tlsSock,
              headers: {
                Host: parsed.host,
                'User-Agent': 'tabby-gui-hub/1.1',
                Accept: '*/*',
              },
              timeout: connectTimeout,
            },
            handleRes,
          )
          req.once('timeout', () => req.destroy(new Error(`Request timed out (${connectTimeout}ms)`)))
          req.once('error', finishErr)
          req.end()
        })
        .catch(finishErr)
      return
    }

    if (proxyUrl && parsed.protocol === 'http:') {
      const proxyPort = proxyUrl.port ? parseInt(proxyUrl.port, 10) : 80
      const headers: Record<string, string> = {
        Host: parsed.host,
        'User-Agent': 'tabby-gui-hub/1.1',
        Accept: '*/*',
      }
      if (proxyUrl.username || proxyUrl.password) {
        const creds = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`
        headers['Proxy-Authorization'] = `Basic ${Buffer.from(creds).toString('base64')}`
      }
      const req = http.request(
        {
          host: proxyUrl.hostname,
          port: proxyPort,
          method: 'GET',
          path: urlStr,
          headers,
          timeout: connectTimeout,
        },
        handleRes,
      )
      req.once('timeout', () => req.destroy(new Error(`Request timed out (${connectTimeout}ms)`)))
      req.once('error', finishErr)
      req.end()
      return
    }

    const client = parsed.protocol === 'https:' ? https : http
    const req = client.get(
      urlStr,
      {
        headers: {
          'User-Agent': 'tabby-gui-hub/1.1',
          Accept: '*/*',
        },
        rejectUnauthorized: true,
        timeout: connectTimeout,
      },
      handleRes,
    )
    req.once('timeout', () => req.destroy(new Error(`Request timed out (${connectTimeout}ms)`)))
    req.once('error', finishErr)
  })

  const status = response.statusCode || 0
  if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
    response.resume()
    if (redirectsLeft <= 0) {
      throw new Error('Too many HTTP redirects.')
    }
    const nextUrl = new URL(response.headers.location, urlStr).toString()
    return openResponse(nextUrl, opts, redirectsLeft - 1)
  }

  if (status < 200 || status >= 300) {
    response.resume()
    throw new Error(`HTTP ${status} from ${parsed.hostname}`)
  }

  return { res: response, finalUrl: urlStr }
}

export async function fetchTextSecure(urlStr: string, opts: HttpFetchOptions = {}): Promise<string> {
  const maxBytes = opts.maxBytes ?? 2 * 1024 * 1024
  const idleTimeout = opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT
  const { res } = await openResponse(urlStr, opts, opts.maxRedirects ?? 6)

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let settled = false

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      res.destroy()
      reject(new Error('Response body timed out.'))
    }, idleTimeout)

    const cleanup = () => clearTimeout(timer)

    res.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > maxBytes) {
        cleanup()
        if (!settled) {
          settled = true
          res.destroy()
          reject(new Error(`Response exceeded max allowed size (${maxBytes} bytes).`))
        }
        return
      }
      chunks.push(chunk)
    })

    res.once('error', err => {
      cleanup()
      if (!settled) {
        settled = true
        reject(err)
      }
    })

    res.once('end', () => {
      cleanup()
      if (!settled) {
        settled = true
        resolve(Buffer.concat(chunks).toString('utf8'))
      }
    })
  })
}

export async function downloadFileWithSha256(
  urlStr: string,
  destFile: string,
  opts: HttpFetchOptions = {},
): Promise<DownloadResult> {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES
  const idleTimeout = opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT
  const { res, finalUrl } = await openResponse(urlStr, opts, opts.maxRedirects ?? 8)

  const contentLength = parseInt(String(res.headers['content-length'] || '0'), 10) || 0
  if (contentLength > maxBytes) {
    res.resume()
    throw new Error(`Remote file size (${contentLength} bytes) exceeds safety limit (${maxBytes} bytes).`)
  }

  const contentType = String(res.headers['content-type'] || '')
  fs.mkdirSync(path.dirname(destFile), { recursive: true })

  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const out = fs.createWriteStream(destFile)
    let downloaded = 0
    let settled = false
    let idleTimer: ReturnType<typeof setTimeout> | null = null

    const resetIdle = () => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        fail(new Error(`Download stalled for ${idleTimeout}ms.`))
      }, idleTimeout)
    }

    const fail = (err: Error) => {
      if (settled) return
      settled = true
      if (idleTimer) clearTimeout(idleTimer)
      res.destroy()
      out.destroy()
      try {
        if (fs.existsSync(destFile)) fs.unlinkSync(destFile)
      } catch {
        // ignore cleanup
      }
      reject(err)
    }

    resetIdle()

    res.on('data', (chunk: Buffer) => {
      resetIdle()
      downloaded += chunk.length
      if (downloaded > maxBytes) {
        fail(new Error(`Download exceeded safety size limit (${maxBytes} bytes).`))
        return
      }
      hash.update(chunk)
      if (opts.onProgress) {
        opts.onProgress(downloaded, contentLength)
      }
    })

    res.once('error', fail)
    out.once('error', fail)

    out.once('finish', () => {
      if (settled) return
      settled = true
      if (idleTimer) clearTimeout(idleTimer)
      out.close(() => {
        resolve({
          sha256: hash.digest('hex'),
          bytes: downloaded,
          finalUrl,
          contentType,
        })
      })
    })

    res.pipe(out)
  })
}

export function computeFileSha256(filePath: string): string {
  const hash = crypto.createHash('sha256')
  hash.update(fs.readFileSync(filePath))
  return hash.digest('hex')
}

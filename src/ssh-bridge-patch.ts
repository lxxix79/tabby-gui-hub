import type { Socket } from 'net'
import { Subscription } from 'rxjs'

const MAX_WRITE_CHUNK = 16384 // Matches OpenSSH standard X11 channel max packet size (16 KiB)

type LogFn = (level: 'info' | 'warn' | 'error', msg: string) => void

export function bridgeSocketToChannelSafe(
  channel: any,
  socket: Socket,
  logger: any,
  logPrefix: string,
  sessionClosing$: any,
  onGuiHubLog?: LogFn,
): void {
  const isX11 = typeof logPrefix === 'string' && logPrefix.toLowerCase().includes('x11')
  const subs = new Subscription()
  const state = {
    stopped: false,
    channelClosed: false,
    channelCloseSent: false,
    remoteEnded: false,
    localEnded: false,
  }
  let writing: Promise<void> = Promise.resolve()

  if (isX11) {
    onGuiHubLog?.('info', `[X11 Bridge] Opened serialized X11 channel bridge (${socket.remoteAddress || '127.0.0.1'}:${socket.remotePort || ''}).`)
  }

  const logErr = (msg: string, err?: unknown) => {
    const detail = err instanceof Error ? err.message : String(err ?? '')
    try {
      logger?.error?.(`${logPrefix}: ${msg}`, err)
    } catch {
      // ignore logger failure
    }
    if (isX11) {
      onGuiHubLog?.('error', `[X11 Bridge] ${msg}${detail ? `: ${detail}` : ''}`)
    }
  }

  const closeChannel = () => {
    if (state.channelClosed || state.channelCloseSent) return
    state.channelCloseSent = true
    try {
      const res = channel?.close?.()
      if (res && typeof res.catch === 'function') {
        res.catch((err: unknown) => logErr('could not close channel', err))
      }
    } catch (err) {
      logErr('could not close channel', err)
    }
  }

  const fail = (err: unknown) => {
    if (state.stopped || state.channelClosed) return
    state.stopped = true
    logErr('forwarding failed', err)
    subs.unsubscribe()
    try {
      socket.destroy()
    } catch {
      // ignore
    }
  }

  const onError = (err: Error) => fail(err)

  const onData = (data: Buffer) => {
    if (state.stopped || state.channelClosed || !data || data.length === 0) return
    // Pause local socket while async native russh write is in flight so packets stay strictly ordered
    socket.pause()
    // Copy buffer immediately so Node's buffer pool never mutates bytes in flight
    const copy = Uint8Array.from(data)
    writing = writing
      .then(async () => {
        if (state.stopped || state.channelClosed) return
        for (let offset = 0; offset < copy.length; offset += MAX_WRITE_CHUNK) {
          if (state.stopped || state.channelClosed) return
          const end = Math.min(offset + MAX_WRITE_CHUNK, copy.length)
          const slice = offset === 0 && end === copy.length ? copy : copy.slice(offset, end)
          await channel.write(slice)
        }
      })
      .then(() => {
        if (!state.stopped && !state.channelClosed && !state.localEnded) {
          socket.resume()
        }
      })
      .catch(fail)
  }

  const onEnd = () => {
    state.localEnded = true
    // Always flush EOF strictly after all queued writes finish
    writing = writing
      .then(async () => {
        if (!state.stopped && !state.channelClosed) {
          await channel?.eof?.()
        }
      })
      .catch(fail)
  }

  const onFinish = () => {
    if (state.channelClosed) {
      socket.destroy()
    }
  }

  const onClose = () => {
    state.stopped = true
    subs.unsubscribe()
    socket.off('data', onData)
    socket.off('end', onEnd)
    socket.off('error', onError)
    socket.off('finish', onFinish)
    socket.off('close', onClose)
    // Wait for pending writes before closing channel when closing cleanly
    writing
      .catch(() => undefined)
      .then(() => closeChannel())
  }

  socket.allowHalfOpen = true
  socket.pause()
  socket.on('error', onError)
  socket.on('close', onClose)
  socket.on('end', onEnd)
  socket.on('finish', onFinish)
  socket.on('data', onData)

  if (channel?.data$?.subscribe) {
    subs.add(
      channel.data$.subscribe({
        next: (data: Uint8Array) => {
          if (!state.stopped && !state.remoteEnded && !state.channelClosed && !socket.writableEnded) {
            socket.write(data)
          }
        },
        error: fail,
      }),
    )
  }

  if (channel?.eof$?.subscribe) {
    subs.add(
      channel.eof$.subscribe(() => {
        state.remoteEnded = true
        if (!state.stopped && !socket.writableEnded) {
          socket.end()
        }
      }),
    )
  }

  if (channel?.closed$?.subscribe) {
    subs.add(
      channel.closed$.subscribe(() => {
        state.channelClosed = true
        socket.pause()
        if (!socket.writableEnded) {
          socket.end()
        }
        if (socket.writableFinished) {
          socket.destroy()
        }
      }),
    )
  }

  if (sessionClosing$?.subscribe) {
    subs.add(
      sessionClosing$.subscribe(() => {
        state.stopped = true
        state.channelClosed = true
        subs.unsubscribe()
        socket.destroy()
      }),
    )
  }

  if (!state.stopped && !state.channelClosed) {
    socket.resume()
  }
}

let patchedProto: any = null

export function patchSshSessionPrototype(targetCtorOrInstance: any, onLog?: LogFn): boolean {
  if (!targetCtorOrInstance) return false
  const proto = typeof targetCtorOrInstance === 'function'
    ? targetCtorOrInstance.prototype
    : Object.getPrototypeOf(targetCtorOrInstance)

  if (!proto || typeof proto.setupSocketChannelEvents !== 'function') {
    return false
  }
  if (proto === patchedProto || proto.setupSocketChannelEvents.__guiHubPatched) {
    return true
  }

  const origFn = proto.setupSocketChannelEvents
  const origSrc = String(origFn)
  const alreadyHasNativeBridge = origSrc.includes('bridgeSocketToChannel')

  const wrapped: any = function (this: any, channel: any, socket: Socket, logPrefix: string) {
    if (alreadyHasNativeBridge) {
      if (typeof logPrefix === 'string' && logPrefix.toLowerCase().includes('x11')) {
        onLog?.('info', '[X11 Bridge] Native Tabby serialized bridge active for X11 channel.')
      }
      return origFn.call(this, channel, socket, logPrefix)
    }
    bridgeSocketToChannelSafe(channel, socket, this?.logger, logPrefix, this?.willDestroy$, onLog)
  }
  wrapped.__guiHubPatched = true
  proto.setupSocketChannelEvents = wrapped
  patchedProto = proto

  onLog?.(
    'info',
    alreadyHasNativeBridge
      ? 'Detected native Tabby serialized SSH bridge; X11 logging hook attached.'
      : 'Patched Tabby SSHSession.setupSocketChannelEvents with serialized 16 KiB X11 bridge (fixes Tabby <= 1.0.238 X11 stream corruption/disconnect).',
  )
  return true
}

export function tryPatchTabbySshModule(onLog?: LogFn): boolean {
  try {
    const dynamicRequire = eval('require')
    const sshMod = dynamicRequire('tabby-ssh')
    if (sshMod?.SSHSession) {
      return patchSshSessionPrototype(sshMod.SSHSession, onLog)
    }
  } catch {
    // tabby-ssh not yet loaded; will patch lazily when first SSH tab attaches
  }
  return false
}

import { Injectable } from '@angular/core'
import { Subscription } from 'rxjs'
import { NotificationsService } from 'tabby-core'
import { BaseTerminalTabComponent, TerminalDecorator } from 'tabby-terminal'
import { patchSshSessionPrototype, tryPatchTabbySshModule } from './ssh-bridge-patch'
import { GuiHubService } from './xserver.service'

interface DecoratedTabState {
  subs: Subscription[]
  lastHintAt: number
}

@Injectable()
export class GuiHubSshDecorator extends TerminalDecorator {
  private states = new WeakMap<BaseTerminalTabComponent<any>, DecoratedTabState>()

  constructor(
    private guiHub: GuiHubService,
    private notifications: NotificationsService,
  ) {
    super()
  }

  private isSshTab(tab: BaseTerminalTabComponent<any>): boolean {
    const profileType = tab.profile?.type
    const componentName = tab.constructor?.name || ''
    return profileType === 'ssh' || componentName.includes('SSH')
  }

  attach(tab: BaseTerminalTabComponent<any>): void {
    if (!this.isSshTab(tab) || this.states.has(tab)) return

    const state: DecoratedTabState = { subs: [], lastHintAt: 0 }
    this.states.set(tab, state)

    const originalDestroy = tab.ngOnDestroy.bind(tab)
    tab.ngOnDestroy = () => {
      this.detach(tab)
      originalDestroy()
    }

    const logFn = (level: 'info' | 'warn' | 'error', msg: string) => this.guiHub.log(level, msg)
    tryPatchTabbySshModule(logFn)
    if ((tab as any).sshSession) {
      patchSshSessionPrototype((tab as any).sshSession, logFn)
    }

    const profile = tab.profile
    const profileKey = this.guiHub.getProfileKey(profile)
    const explicitPolicy = profileKey ? this.guiHub.store.profilePolicies[profileKey] : undefined
    const enableX11 = this.guiHub.shouldEnableX11ForProfile(profile)

    if (profile) {
      if (!profile.options) profile.options = {}
      if (enableX11) {
        if (!profile.options.x11) {
          profile.options.x11 = true
          this.guiHub.log('info', `Enabled X11 forwarding on SSH tab "${profile.name || tab.title || 'SSH'}".`)
        }
      } else if (explicitPolicy === 'disabled') {
        profile.options.x11 = false
      }
    }

    // Only start X Server on-demand when THIS SSH session actually has X11 enabled!
    if (enableX11) {
      const mode = this.guiHub.store.startupMode
      if (mode === 'auto' || mode === 'on-demand') {
        void this.guiHub.ensureRunning(true)
      }
    }

    // Passively observe SSH session output for telltale X11 failures and offer actionable hints
    let outputSub: Subscription | null = null
    const bindSession = (session: any) => {
      if (outputSub) {
        outputSub.unsubscribe()
        outputSub = null
      }
      if (!session?.output$ || typeof session.output$.subscribe !== 'function') return

      outputSub = session.output$.subscribe((chunk: any) => {
        if (!this.guiHub.store.passiveErrorHints) return
        const now = Date.now()
        if (now - state.lastHintAt < 60000) return

        const text = typeof chunk === 'string'
          ? chunk
          : Buffer.isBuffer(chunk)
            ? chunk.toString('utf8')
            : ''
        if (!text) return

        if (/X11 forwarding request failed|xauth:\s*(not found|command not found)/i.test(text)) {
          state.lastHintAt = now
          this.guiHub.log('warn', 'Detected remote X11 forwarding / xauth error in SSH output.')
          this.notifications.error(this.guiHub.t('notifHintXauth'))
        } else if (/(?:Can't|cannot) open display|Unable to connect to the X server|ECONNREFUSED\s+(?:127\.0\.0\.1|::1|localhost):60\d\d/i.test(text)) {
          state.lastHintAt = now
          this.guiHub.log('warn', 'Detected DISPLAY / X server connection error in SSH output.')
          this.notifications.error(this.guiHub.t('notifHintDisplay'))
        }
      })
      state.subs.push(outputSub)
    }

    bindSession(tab.session)
    if (tab.sessionChanged$ && typeof tab.sessionChanged$.subscribe === 'function') {
      state.subs.push(
        tab.sessionChanged$.subscribe((session: any) => {
          if ((tab as any).sshSession) {
            patchSshSessionPrototype((tab as any).sshSession, logFn)
          }
          bindSession(session)
        }),
      )
    }
  }

  detach(tab: BaseTerminalTabComponent<any>): void {
    const state = this.states.get(tab)
    if (!state) return
    for (const sub of state.subs) {
      try {
        sub.unsubscribe()
      } catch {
        // ignore
      }
    }
    state.subs = []
    this.states.delete(tab)
  }
}

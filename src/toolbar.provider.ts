import { Injectable } from '@angular/core'
import { ToolbarButton, ToolbarButtonProvider } from 'tabby-core'
import { GuiHubService } from './xserver.service'

const X11_TOOLBAR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
  <rect x="2.5" y="3.5" width="19" height="14" rx="2.5"/>
  <path d="M8.5 20.5h7"/>
  <path d="M12 17.5v3"/>
  <path d="M8.5 7.8l7 5.4"/>
  <path d="M15.5 7.8l-7 5.4"/>
</svg>`

@Injectable()
export class GuiHubToolbarButtonProvider extends ToolbarButtonProvider {
  constructor(private guiHub: GuiHubService) {
    super()
  }

  private getStateLabel(): string {
    const s = this.guiHub.getStatus()
    if (this.guiHub.isProvisioning()) {
      const src = s.provisionSource ? ` · ${s.provisionSource}` : ''
      return `${this.guiHub.t('stateDownloading')} (${s.provisionPercent}%)${src}`
    }
    switch (s.state) {
      case 'running':
        return `${this.guiHub.t('stateRunning')} (${s.display || ''})`
      case 'starting':
        return this.guiHub.t('stateStarting')
      case 'external':
        return `${this.guiHub.t('stateExternal')} (${s.display || ''})`
      case 'native':
        return `${this.guiHub.t('stateNative')} (${s.display || ''})`
      case 'error':
        return this.guiHub.t('stateError')
      default:
        return this.guiHub.t('stateStopped')
    }
  }

  provide(): ToolbarButton[] {
    return [
      {
        icon: X11_TOOLBAR_SVG,
        title: this.guiHub.t('tbTitle'),
        weight: 6,
        submenu: async () => {
          const status = this.guiHub.getStatus()
          const autoX11 = this.guiHub.store.autoEnableSshX11
          const items: ToolbarButton[] = [
            {
              title: `${this.guiHub.t('tbStatusPrefix')}${this.getStateLabel()}`,
              click: () => this.guiHub.openSettingsTab(),
            },
          ]

          if (status.state === 'running' && status.managedByPlugin) {
            items.push(
              {
                title: this.guiHub.t('btnRestart'),
                click: () => void this.guiHub.restart(false),
              },
              {
                title: this.guiHub.t('btnStop'),
                click: () => this.guiHub.stop(false),
              },
            )
          } else if (status.state !== 'native' && !this.guiHub.isProvisioning()) {
            const rt = this.guiHub.getRuntimeInfo()
            if (!rt.installed && process.platform === 'win32') {
              items.push({
                title: this.guiHub.t('tbAutoDownload'),
                click: () => {
                  void this.guiHub.autoProvisionRuntime(false).then(ok => {
                    if (ok) void this.guiHub.start(false)
                  })
                },
              })
            } else {
              items.push({
                title: this.guiHub.t('btnStart'),
                click: () => void this.guiHub.start(false),
              })
            }
          }

          const activeSsh = this.guiHub.getActiveSshTerminal()
          if (activeSsh) {
            const tabName = activeSsh.profile?.name || activeSsh.title || 'SSH'
            const tabX11 = this.guiHub.isX11EnabledForTab(activeSsh)
            items.push({
              title: tabX11
                ? this.guiHub.t('tbSessionDisable', { name: tabName })
                : this.guiHub.t('tbSessionEnable', { name: tabName }),
              click: () => {
                this.guiHub.toggleX11ForTab(activeSsh)
              },
            })
          }

          items.push(
            {
              title: `${this.guiHub.t('tbToggleAutoX11')}${autoX11 ? this.guiHub.t('tbOn') : this.guiHub.t('tbOff')}`,
              click: () => {
                this.guiHub.store.autoEnableSshX11 = !this.guiHub.store.autoEnableSshX11
                this.guiHub.save()
              },
            },
            {
              title: this.guiHub.t('tbQuickDiag'),
              click: () => this.guiHub.runRemoteDiagnostic(),
            },
            {
              title: this.guiHub.t('tbQuickGuiTest'),
              click: () => this.guiHub.runQuickGuiTest(),
            },
            {
              title: this.guiHub.t('btnOpenSettings'),
              click: () => this.guiHub.openSettingsTab(),
            },
          )

          return items
        },
      },
    ]
  }
}

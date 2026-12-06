import { Injectable } from '@angular/core'
import { BaseTabComponent, MenuItemOptions, SplitTabComponent, TabContextMenuItemProvider } from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'
import { GuiHubService } from './xserver.service'

@Injectable()
export class GuiHubTabContextMenuProvider extends TabContextMenuItemProvider {
  weight = 2

  constructor(private guiHub: GuiHubService) {
    super()
  }

  private resolveSshTab(tab: BaseTabComponent): BaseTerminalTabComponent<any> | null {
    let target: BaseTabComponent | null = tab
    if (tab instanceof SplitTabComponent || typeof (tab as any).getFocusedTab === 'function') {
      target = (tab as SplitTabComponent).getFocusedTab()
    }
    if (!target) return null
    const term = target as BaseTerminalTabComponent<any>
    const isSsh = term.profile?.type === 'ssh' || (term.constructor?.name || '').includes('SSH')
    return isSsh ? term : null
  }

  async getItems(tab: BaseTabComponent): Promise<MenuItemOptions[]> {
    const sshTab = this.resolveSshTab(tab)
    if (!sshTab) return []

    const enabled = this.guiHub.isX11EnabledForTab(sshTab)
    const items: MenuItemOptions[] = [
      {
        type: 'checkbox',
        label: this.guiHub.t('ctxToggleX11'),
        checked: enabled,
        click: () => {
          this.guiHub.toggleX11ForTab(sshTab)
        },
      },
    ]

    if (enabled) {
      items.push({
        label: this.guiHub.t('ctxDiagX11'),
        click: () => {
          this.guiHub.runRemoteDiagnostic(sshTab)
        },
      })
    }

    return items
  }
}

import { CommonModule } from '@angular/common'
import { NgModule } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { ConfigProvider, HotkeyProvider, TabContextMenuItemProvider, ToolbarButtonProvider } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'
import { TerminalDecorator } from 'tabby-terminal'
import { GuiHubConfigProvider, GuiHubHotkeyProvider } from './config'
import { GuiHubSettingsTabComponent, GuiHubSettingsTabProvider } from './settings.component'
import { GuiHubTabContextMenuProvider } from './tab-context-menu.provider'
import { GuiHubToolbarButtonProvider } from './toolbar.provider'
import { GuiHubSshDecorator } from './x11-ssh.decorator'
import { GuiHubService } from './xserver.service'

@NgModule({
  imports: [CommonModule, FormsModule],
  declarations: [GuiHubSettingsTabComponent],
  providers: [
    { provide: ConfigProvider, useClass: GuiHubConfigProvider, multi: true },
    { provide: HotkeyProvider, useClass: GuiHubHotkeyProvider, multi: true },
    { provide: ToolbarButtonProvider, useClass: GuiHubToolbarButtonProvider, multi: true },
    { provide: TabContextMenuItemProvider, useClass: GuiHubTabContextMenuProvider, multi: true },
    { provide: SettingsTabProvider, useClass: GuiHubSettingsTabProvider, multi: true },
    { provide: TerminalDecorator, useClass: GuiHubSshDecorator, multi: true },
  ],
})
export default class GuiHubModule {
  constructor(guiHub: GuiHubService) {
    guiHub.init()
  }
}

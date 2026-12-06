import { Injectable } from '@angular/core'
import { ConfigProvider, HotkeyDescription, HotkeyProvider } from 'tabby-core'
import { DEFAULT_GUI_HUB_CONFIG } from './types'

@Injectable()
export class GuiHubConfigProvider extends ConfigProvider {
  defaults = {
    guiHub: JSON.parse(JSON.stringify(DEFAULT_GUI_HUB_CONFIG)),
    hotkeys: {
      'gui-hub:toggle-server': ['Ctrl-Shift-X'],
      'gui-hub:test-x11': ['Ctrl-Alt-X'],
    },
  }
}

@Injectable()
export class GuiHubHotkeyProvider extends HotkeyProvider {
  async provide(): Promise<HotkeyDescription[]> {
    return [
      {
        id: 'gui-hub:toggle-server',
        name: 'GUI Hub: Start or Stop Portable X Server / 启动或停止便携 X Server',
      },
      {
        id: 'gui-hub:test-x11',
        name: 'GUI Hub: Run X11 Diagnostic in Active SSH Tab / 诊断当前 SSH X11 环境',
      },
    ]
  }
}

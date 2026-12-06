declare module '@angular/common' {
  export class CommonModule {}
}

declare module '@angular/forms' {
  export class FormsModule {}
}

declare module '@angular/core' {
  export function Component(meta: any): ClassDecorator
  export function NgModule(meta: any): ClassDecorator
  export function Injectable(meta?: any): ClassDecorator
  export function Input(bindingName?: string): PropertyDecorator
  export function Optional(): ParameterDecorator
  export function Inject(token: any): ParameterDecorator
  export interface OnInit {
    ngOnInit(): void
  }
  export interface OnDestroy {
    ngOnDestroy(): void
  }
  export class ChangeDetectorRef {
    detectChanges(): void
    markForCheck(): void
  }
  export class NgZone {
    run<T>(fn: (...args: any[]) => T): T
  }
}

declare module 'rxjs' {
  export class Subscription {
    add(teardown: Subscription | (() => void)): void
    unsubscribe(): void
  }
  export class Observable<T = any> {
    subscribe(next?: (value: T) => void, error?: (err: any) => void): Subscription
    pipe(...ops: any[]): Observable<any>
  }
  export class Subject<T = any> extends Observable<T> {
    next(value?: T): void
    complete(): void
  }
}

declare module 'tabby-core' {
  export default class TabbyCoreModule {}
  export class ConfigProvider {
    defaults: any
  }
  export interface HotkeyDescription {
    id: string
    name: string
  }
  export abstract class HotkeyProvider {
    abstract provide(): Promise<HotkeyDescription[]>
  }
  export interface ToolbarButton {
    icon?: string
    title: string
    touchBarNSImage?: string
    touchBarTitle?: string
    weight?: number
    click?: () => void
    submenu?: () => Promise<ToolbarButton[]>
  }
  export abstract class ToolbarButtonProvider {
    abstract provide(): ToolbarButton[]
  }
  export interface MenuItemOptions {
    type?: 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio'
    label?: string
    sublabel?: string
    enabled?: boolean
    checked?: boolean
    submenu?: MenuItemOptions[]
    click?: () => void
  }
  export abstract class TabContextMenuItemProvider {
    weight: number
    abstract getItems(tab: BaseTabComponent, tabHeader?: boolean): Promise<MenuItemOptions[]>
  }
  export class BaseTabComponent {
    title: string
    customTitle?: string
    hasFocus?: boolean
    ngOnDestroy(): void
  }
  export class SplitTabComponent extends BaseTabComponent {
    getFocusedTab(): BaseTabComponent | null
    getAllTabs(): BaseTabComponent[]
  }
  export class ConfigService {
    store: any
    ready$: { subscribe(fn: (v?: any) => void): any }
    changed$: { subscribe(fn: (v?: any) => void): any }
    save(): Promise<void>
  }
  export class AppService {
    tabs: BaseTabComponent[]
    activeTab: BaseTabComponent | null
    activeTabChange$: { subscribe(fn: (tab: BaseTabComponent | null) => void): any }
    tabOpened$: { subscribe(fn: (tab: BaseTabComponent) => void): any }
    openNewTabRaw<T extends BaseTabComponent>(params: { type: any; inputs?: Record<string, any> }): T
    selectTab(tab: BaseTabComponent | null): void
  }
  export class ProfilesService {
    getProfiles(): Promise<any[]>
  }
  export class HotkeysService {
    hotkey$: { subscribe(fn: (hotkey: string) => void): any }
  }
  export class NotificationsService {
    notice(text: string): void
    info(text: string, details?: string): void
    error(text: string, details?: string): void
  }
  export class PlatformService {
    getConfigPath?(): string | null
    pickDirectory?(): Promise<string | null>
    openPath?(targetPath: string): void
    openExternal?(url: string): void
    showItemInFolder?(targetPath: string): void
    showMessageBox?(options: any): Promise<any>
  }
}

declare module 'tabby-settings' {
  import { BaseTabComponent } from 'tabby-core'
  export class SettingsTabComponent extends BaseTabComponent {
    activeTab: string
  }
  export abstract class SettingsTabProvider {
    id: string
    icon: string
    title: string
    weight?: number
    abstract getComponentType(): any
  }
}

declare module 'tabby-terminal' {
  import { BaseTabComponent } from 'tabby-core'
  export class BaseTerminalTabComponent<T = any> extends BaseTabComponent {
    profile: any
    session: any
    input$?: { subscribe(fn: (v: any) => void): any }
    sessionChanged$?: { subscribe(fn: (v: any) => void): any }
    sendInput(data: string): void
  }
  export abstract class TerminalDecorator {
    attach(tab: BaseTerminalTabComponent<any>): void | Promise<void>
    detach(tab: BaseTerminalTabComponent<any>): void
  }
}

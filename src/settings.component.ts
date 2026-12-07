import { ChangeDetectorRef, Component, Injectable, NgZone, OnDestroy, OnInit } from '@angular/core'
import { Subscription } from 'rxjs'
import { NotificationsService } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'
import {
  DEFAULT_HTTPS_MIRRORS,
  ProvisionProgress,
  RuntimeInfo,
  X11ProbeResult,
  XServerStatusSnapshot,
} from './types'
import { GuiHubService } from './xserver.service'

type SettingsSection = 'status' | 'runtime' | 'server' | 'ssh' | 'diag'

interface SavedSshProfileItem {
  id: string
  name: string
  host: string
  groupId: string
  groupName: string
  x11: boolean
}

interface GroupOptionItem {
  key: string
  label: string
  count: number
}

interface EnabledSessionItem {
  id: string
  name: string
  host: string
  groupName: string
}

function tryGetElectronDialog(): any {
  const candidates = ['@electron/remote', 'electron']
  for (const modName of candidates) {
    try {
      // Avoid static webpack bundling for optional Electron remote modules
      const dynamicRequire = eval('require')
      const mod = dynamicRequire(modName)
      const dialog = mod?.dialog || mod?.remote?.dialog
      if (dialog && typeof dialog.showOpenDialog === 'function') {
        return dialog
      }
    } catch {
      // try next
    }
  }
  return null
}

@Component({
  selector: 'tabby-gui-hub-settings',
  template: `
    <div class="gh-root">
      <div class="gh-header">
        <div class="gh-title-wrap">
          <h3 class="gh-title">{{ hub.t('brand') }}</h3>
          <span class="gh-subtitle">{{ hub.t('subtitle') }}</span>
          <span class="gh-status-pill" [ngClass]="'state-' + status.state">
            <span class="gh-dot"></span>
            {{ stateLabel }}
            <ng-container *ngIf="status.display"> · {{ status.display }}</ng-container>
          </span>
        </div>
        <div class="gh-seg">
          <button type="button" [class.active]="hub.store.language === 'zh'" (click)="hub.setLanguage('zh')">中文</button>
          <button type="button" [class.active]="hub.store.language === 'en'" (click)="hub.setLanguage('en')">English</button>
        </div>
      </div>

      <div class="gh-shell">
        <nav class="gh-nav">
          <button type="button" class="gh-nav-btn" [class.active]="section === 'status'" (click)="section = 'status'">
            <span>{{ hub.t('navStatus') }}</span>
          </button>
          <button type="button" class="gh-nav-btn" [class.active]="section === 'runtime'" (click)="section = 'runtime'">
            <span>{{ hub.t('navRuntime') }}</span>
          </button>
          <button type="button" class="gh-nav-btn" [class.active]="section === 'server'" (click)="section = 'server'">
            <span>{{ hub.t('navServer') }}</span>
          </button>
          <button type="button" class="gh-nav-btn" [class.active]="section === 'ssh'" (click)="section = 'ssh'; refreshProfiles()">
            <span>{{ hub.t('navSsh') }}</span>
            <span class="gh-nav-badge" *ngIf="enabledSessions.length > 0">{{ enabledSessions.length }}</span>
          </button>
          <button type="button" class="gh-nav-btn" [class.active]="section === 'diag'" (click)="section = 'diag'">
            <span>{{ hub.t('navDiag') }}</span>
          </button>
        </nav>

        <div class="gh-workspace">
          <!-- SECTION 1: X SERVER STATUS -->
          <ng-container *ngIf="section === 'status'">
            <div class="gh-card">
              <div class="gh-card-head">
                <span class="gh-card-title">{{ hub.t('secStatus') }}</span>
                <div class="gh-actions">
                  <button
                    type="button"
                    class="gh-btn gh-btn-primary"
                    [disabled]="busy || hub.isProvisioning() || status.state === 'starting'"
                    *ngIf="status.state !== 'running' && status.state !== 'native'"
                    (click)="onStart()"
                  >{{ hub.t('btnStart') }}</button>
                  <button
                    type="button"
                    class="gh-btn"
                    [disabled]="busy"
                    *ngIf="status.state === 'running' && status.managedByPlugin"
                    (click)="onRestart()"
                  >{{ hub.t('btnRestart') }}</button>
                  <button
                    type="button"
                    class="gh-btn gh-btn-danger-ghost"
                    [disabled]="busy"
                    *ngIf="status.state === 'running' && status.managedByPlugin"
                    (click)="onStop()"
                  >{{ hub.t('btnStop') }}</button>
                  <button type="button" class="gh-btn" [disabled]="busy" (click)="onProbe()">
                    {{ hub.t('btnProbe') }}
                  </button>
                </div>
              </div>

              <div class="gh-kv-grid">
                <div class="gh-kv">
                  <span class="gh-kv-k">{{ hub.t('lblStatus') }}</span>
                  <span class="gh-kv-v">{{ stateLabel }}</span>
                </div>
                <div class="gh-kv">
                  <span class="gh-kv-k">{{ hub.t('lblDisplay') }}</span>
                  <span class="gh-kv-v gh-mono">{{ status.display || '—' }}</span>
                </div>
                <div class="gh-kv">
                  <span class="gh-kv-k">{{ hub.t('lblEndpoint') }}</span>
                  <span class="gh-kv-v gh-mono">{{ endpointText }}</span>
                </div>
                <div class="gh-kv">
                  <span class="gh-kv-k">{{ hub.t('lblPid') }}</span>
                  <span class="gh-kv-v gh-mono">{{ status.pid || '—' }}</span>
                </div>
              </div>

              <div class="gh-progress-wrap" style="margin-top: 12px; margin-bottom: 0;" *ngIf="activeProgress as prog">
                <div class="gh-progress-bar">
                  <div class="gh-progress-fill" [style.width.%]="prog.percent"></div>
                </div>
                <div class="gh-progress-text gh-mono">
                  {{ prog.percent }}%<ng-container *ngIf="prog.source"> · {{ prog.source }}</ng-container> — {{ prog.detail }}
                </div>
              </div>

              <div class="gh-runtime-banner" style="margin-top: 12px; margin-bottom: 0;" [class.ready]="runtime.installed">
                <div class="gh-runtime-main">{{ runtimeSummary }}</div>
                <div class="gh-runtime-path gh-mono" *ngIf="runtime.binaryPath">{{ runtime.binaryPath }}</div>
              </div>

              <div class="gh-alert gh-alert-error" *ngIf="status.lastError">
                {{ status.lastError }}
              </div>

              <div class="gh-alert" [ngClass]="lastProbe.reachable && !lastProbe.accessDenied ? 'gh-alert-ok' : 'gh-alert-warn'" *ngIf="lastProbe">
                {{ lastProbe.endpoint }} · {{ lastProbe.latencyMs }}ms · {{ lastProbe.detail }}
              </div>
            </div>
          </ng-container>

          <!-- SECTION 2: PORTABLE RUNTIME -->
          <ng-container *ngIf="section === 'runtime'">
            <div class="gh-card">
              <div class="gh-card-head">
                <span class="gh-card-title">{{ hub.t('secRuntime') }}</span>
                <div class="gh-actions">
                  <button type="button" class="gh-btn gh-btn-sm" (click)="hub.openDataFolder()">
                    {{ hub.t('btnOpenDataDir') }}
                  </button>
                  <button type="button" class="gh-btn gh-btn-sm" (click)="refreshAll()">
                    {{ hub.t('btnRefresh') }}
                  </button>
                </div>
              </div>

              <div class="gh-runtime-banner" [class.ready]="runtime.installed">
                <div class="gh-runtime-main">{{ runtimeSummary }}</div>
                <div class="gh-runtime-path gh-mono" *ngIf="runtime.binaryPath">{{ runtime.binaryPath }}</div>
                <div class="gh-runtime-path gh-mono" *ngIf="!runtime.binaryPath">{{ runtime.managedDir }}</div>
                <div class="gh-runtime-verified gh-mono" *ngIf="runtime.installedManifest">
                  {{ hub.t('lblVerifiedInfo', {
                    version: runtime.installedManifest.version,
                    source: runtime.installedManifest.source,
                    sha: runtime.installedManifest.sha256.slice(0, 16)
                  }) }}
                </div>
              </div>

              <div class="gh-progress-wrap" *ngIf="activeProgress as prog">
                <div class="gh-progress-bar">
                  <div class="gh-progress-fill" [style.width.%]="prog.percent"></div>
                </div>
                <div class="gh-progress-text gh-mono">
                  {{ prog.percent }}%<ng-container *ngIf="prog.source"> · {{ prog.source }}</ng-container> — {{ prog.detail }}
                </div>
              </div>

              <div class="gh-alert gh-alert-warn" *ngIf="status.provisionError && !activeProgress">
                {{ status.provisionError }}
              </div>

              <div class="gh-actions gh-actions-wrap">
                <button type="button" class="gh-btn gh-btn-primary" [disabled]="busy || hub.isProvisioning()" (click)="onAutoDownload()">
                  {{ hub.t('btnAutoDownload') }}
                </button>
                <button type="button" class="gh-btn" [disabled]="busy || hub.isProvisioning()" (click)="onImportZip()">
                  {{ hub.t('btnImportZip') }}
                </button>
                <button type="button" class="gh-btn" [disabled]="busy || hub.isProvisioning()" (click)="onImportFolder()">
                  {{ hub.t('btnImportFolder') }}
                </button>
                <button type="button" class="gh-btn" [disabled]="busy || hub.isProvisioning()" (click)="onPickCustomBinary()">
                  {{ hub.t('btnPickBinary') }}
                </button>
                <button
                  type="button"
                  class="gh-btn gh-btn-danger-ghost"
                  [disabled]="busy || hub.isProvisioning()"
                  *ngIf="runtime.source === 'managed'"
                  (click)="onRemoveManaged()"
                >{{ hub.t('btnRemoveRuntime') }}</button>
              </div>

              <div class="gh-divider"></div>

              <div class="gh-field">
                <label>{{ hub.t('lblDownloadUrl') }}</label>
                <div class="gh-row-inline">
                  <input
                    class="gh-input gh-mono"
                    [(ngModel)]="hub.store.portableDownloadUrl"
                    [placeholder]="hub.t('lblDownloadUrlPh')"
                    (ngModelChange)="hub.save()"
                  />
                  <button
                    type="button"
                    class="gh-btn"
                    [disabled]="busy || !hub.store.portableDownloadUrl.trim()"
                    (click)="onDownloadUrl()"
                  >{{ hub.t('btnDownloadUrl') }}</button>
                </div>
              </div>

              <div class="gh-grid-2">
                <div class="gh-field">
                  <label>{{ hub.t('lblCustomBinary') }}</label>
                  <div class="gh-row-inline">
                    <input
                      class="gh-input gh-mono"
                      [(ngModel)]="hub.store.customBinaryPath"
                      placeholder="vcxsrv.exe / XWin_MobaX.exe"
                      (ngModelChange)="onPathChanged()"
                    />
                    <button
                      type="button"
                      class="gh-btn gh-btn-sm"
                      *ngIf="hub.store.customBinaryPath"
                      (click)="hub.store.customBinaryPath = ''; onPathChanged()"
                    >{{ hub.t('btnClearBinary') }}</button>
                  </div>
                  <small class="gh-hint">{{ hub.t('lblCustomBinaryHint') }}</small>
                </div>

                <div class="gh-field">
                  <label>{{ hub.t('lblDataDir') }}</label>
                  <input
                    class="gh-input gh-mono"
                    [(ngModel)]="hub.store.dataDir"
                    [placeholder]="hub.t('lblDataDirPh')"
                    (ngModelChange)="onPathChanged()"
                  />
                </div>
              </div>
            </div>

            <div class="gh-card">
              <div class="gh-card-head">
                <span class="gh-card-title">{{ hub.t('secAutoProvision') }}</span>
                <button type="button" class="gh-btn gh-btn-sm" (click)="onResetMirrors()">
                  {{ hub.t('btnResetMirrors') }}
                </button>
              </div>

              <div class="gh-checks">
                <label class="gh-check">
                  <input type="checkbox" [(ngModel)]="hub.store.autoDownloadRuntime" (ngModelChange)="hub.save()" />
                  <span>{{ hub.t('lblAutoDownload') }}</span>
                </label>
                <label class="gh-check">
                  <input type="checkbox" [(ngModel)]="hub.store.enableMirrorFallback" (ngModelChange)="hub.save()" />
                  <span>{{ hub.t('lblMirrorFallback') }}</span>
                </label>
                <label class="gh-check">
                  <input type="checkbox" [(ngModel)]="hub.store.strictMirrorVerification" (ngModelChange)="hub.save()" />
                  <span>{{ hub.t('lblStrictMirror') }}</span>
                </label>
                <small class="gh-hint gh-hint-indent">{{ hub.t('lblStrictMirrorHint') }}</small>
              </div>

              <div class="gh-field" style="margin-top: 12px;">
                <label>{{ hub.t('lblMirrorPrefixes') }}</label>
                <textarea
                  rows="3"
                  class="gh-input gh-mono gh-textarea"
                  [ngModel]="mirrorPrefixesText"
                  (ngModelChange)="onMirrorsChange($event)"
                ></textarea>
              </div>

              <div class="gh-grid-2">
                <div class="gh-field">
                  <label>{{ hub.t('lblProxyUrl') }}</label>
                  <input
                    class="gh-input gh-mono"
                    [(ngModel)]="hub.store.proxyUrl"
                    [placeholder]="hub.t('lblProxyUrlPh')"
                    (ngModelChange)="hub.save()"
                  />
                </div>
                <div class="gh-field">
                  <label>{{ hub.t('lblPinnedSha') }}</label>
                  <input
                    class="gh-input gh-mono"
                    [(ngModel)]="hub.store.pinnedSha256"
                    [placeholder]="hub.t('lblPinnedShaPh')"
                    (ngModelChange)="hub.save()"
                  />
                </div>
              </div>
            </div>

            <div class="gh-card">
              <div class="gh-card-head">
                <span class="gh-card-title">{{ hub.t('secOfflineGuide') }}</span>
              </div>
              <div class="gh-guide">
                <p>{{ hub.t('guideStep1') }}</p>
                <p>{{ hub.t('guideStep2') }}</p>
                <p>{{ hub.t('guideStep3') }}</p>
                <p>{{ hub.t('guideStep4') }}</p>
              </div>
            </div>
          </ng-container>

          <!-- SECTION 3: X SERVER OPTIONS -->
          <ng-container *ngIf="section === 'server'">
            <div class="gh-card">
              <div class="gh-card-head">
                <span class="gh-card-title">{{ hub.t('secLaunchOpts') }}</span>
              </div>

              <div class="gh-grid-2">
                <div class="gh-field">
                  <label>{{ hub.t('lblStartupMode') }}</label>
                  <select class="gh-input" [(ngModel)]="hub.store.startupMode" (ngModelChange)="hub.save()">
                    <option value="on-demand">{{ hub.t('optStartupOnDemand') }}</option>
                    <option value="auto">{{ hub.t('optStartupAuto') }}</option>
                    <option value="manual">{{ hub.t('optStartupManual') }}</option>
                  </select>
                </div>

                <div class="gh-field">
                  <label>{{ hub.t('lblWindowMode') }}</label>
                  <select class="gh-input" [(ngModel)]="hub.store.windowMode" (ngModelChange)="hub.save()">
                    <option value="multiwindow">{{ hub.t('optWinMulti') }}</option>
                    <option value="rootless">{{ hub.t('optWinRootless') }}</option>
                    <option value="single">{{ hub.t('optWinSingle') }}</option>
                    <option value="fullscreen">{{ hub.t('optWinFull') }}</option>
                  </select>
                </div>
              </div>

              <div class="gh-grid-2">
                <div class="gh-field">
                  <label>{{ hub.t('lblDisplayMode') }}</label>
                  <select class="gh-input" [(ngModel)]="hub.store.displayMode" (ngModelChange)="hub.save()">
                    <option value="auto">{{ hub.t('optDisplayAuto') }}</option>
                    <option value="fixed">{{ hub.t('optDisplayFixed') }}</option>
                  </select>
                </div>

                <div class="gh-field">
                  <label>{{ hub.t('lblDisplayNumber') }}</label>
                  <input
                    type="number"
                    min="0"
                    max="99"
                    class="gh-input gh-mono"
                    [(ngModel)]="hub.store.displayNumber"
                    (ngModelChange)="hub.save()"
                  />
                </div>
              </div>

              <div class="gh-field" style="margin-top: 10px;" *ngIf="hub.store.windowMode === 'single'">
                <label>{{ hub.t('lblSingleSize') }}</label>
                <input
                  class="gh-input gh-mono"
                  [(ngModel)]="hub.store.singleWindowSize"
                  placeholder="1280x800"
                  (ngModelChange)="hub.save()"
                />
              </div>

              <div class="gh-checks">
                <label class="gh-check">
                  <input type="checkbox" [(ngModel)]="hub.store.stopOnExit" (ngModelChange)="hub.save()" />
                  <span>{{ hub.t('lblStopOnExit') }}</span>
                </label>
                <label class="gh-check">
                  <input type="checkbox" [(ngModel)]="hub.store.reuseExternalServer" (ngModelChange)="hub.save()" />
                  <span>{{ hub.t('lblReuseExternal') }}</span>
                </label>
              </div>
            </div>

            <div class="gh-card">
              <div class="gh-card-head">
                <span class="gh-card-title">{{ hub.t('secRenderOpts') }}</span>
              </div>

              <div class="gh-checks">
                <label class="gh-check">
                  <input type="checkbox" [(ngModel)]="hub.store.clipboard" (ngModelChange)="hub.save()" />
                  <span>{{ hub.t('lblClipboard') }}</span>
                </label>
                <label class="gh-check">
                  <input type="checkbox" [(ngModel)]="hub.store.nativeOpenGL" (ngModelChange)="hub.save()" />
                  <span>{{ hub.t('lblNativeOpenGL') }}</span>
                </label>
                <label class="gh-check">
                  <input type="checkbox" [(ngModel)]="hub.store.disableAccessControl" (ngModelChange)="hub.save()" />
                  <span>{{ hub.t('lblDisableAc') }}</span>
                </label>
                <small class="gh-hint gh-hint-indent">{{ hub.t('lblDisableAcHint') }}</small>
                <label class="gh-check">
                  <input type="checkbox" [(ngModel)]="hub.store.dpiAuto" (ngModelChange)="hub.save()" />
                  <span>{{ hub.t('lblDpiAuto') }}</span>
                </label>
                <label class="gh-check">
                  <input type="checkbox" [(ngModel)]="hub.store.hideTrayIcon" (ngModelChange)="hub.save()" />
                  <span>{{ hub.t('lblHideTray') }}</span>
                </label>
              </div>

              <div class="gh-field" style="margin-top: 12px;">
                <label>{{ hub.t('lblExtraArgs') }}</label>
                <input
                  class="gh-input gh-mono"
                  [(ngModel)]="hub.store.extraArgs"
                  [placeholder]="hub.t('lblExtraArgsPh')"
                  (ngModelChange)="hub.save()"
                />
              </div>
            </div>
          </ng-container>

          <!-- SECTION 4: SELECT X11 SESSIONS -->
          <ng-container *ngIf="section === 'ssh'">
            <!-- Global policy card FIRST (disabled by default) -->
            <div class="gh-card">
              <div class="gh-card-head">
                <span class="gh-card-title">{{ hub.t('secSshGlobal') }}</span>
              </div>

              <div class="gh-checks">
                <label class="gh-check">
                  <input type="checkbox" [(ngModel)]="hub.store.autoEnableSshX11" (ngModelChange)="hub.save()" />
                  <span>{{ hub.t('lblAutoSshX11') }}</span>
                </label>
                <label class="gh-check">
                  <input type="checkbox" [(ngModel)]="hub.store.autoSyncTabbyDisplay" (ngModelChange)="hub.save()" />
                  <span>{{ hub.t('lblAutoSyncDisplay') }}</span>
                </label>
                <label class="gh-check">
                  <input type="checkbox" [(ngModel)]="hub.store.passiveErrorHints" (ngModelChange)="hub.save()" />
                  <span>{{ hub.t('lblPassiveHints') }}</span>
                </label>
              </div>
            </div>

            <!-- Per-session selector card BELOW (active when global X11 is disabled) -->
            <div class="gh-card">
              <div class="gh-card-head">
                <span class="gh-card-title">{{ hub.t('secSshProfiles') }}</span>
                <div class="gh-actions">
                  <button
                    type="button"
                    class="gh-btn gh-btn-sm gh-btn-danger-ghost"
                    *ngIf="!hub.store.autoEnableSshX11 && enabledSessions.length > 0"
                    (click)="onClearAllSessions()"
                  >{{ hub.t('btnClearSessions') }}</button>
                  <button type="button" class="gh-btn gh-btn-sm" (click)="refreshProfiles()">
                    {{ hub.t('btnRefresh') }}
                  </button>
                </div>
              </div>

              <div class="gh-alert gh-alert-warn" style="margin-top: 0;" *ngIf="hub.store.autoEnableSshX11">
                {{ hub.t('lblGlobalActiveNotice') }}
              </div>

              <ng-container *ngIf="!hub.store.autoEnableSshX11">
                <div class="gh-alert gh-alert-ok" style="margin-top: 0; margin-bottom: 12px;">
                  {{ hub.t('lblPerSessionTip') }}
                </div>

                <!-- Cascading Group -> Session selector (stacked vertically for full width) -->
                <div class="gh-picker-stack">
                  <div class="gh-field">
                    <label>{{ hub.t('lblSelectGroup') }}</label>
                    <select
                      class="gh-input gh-select"
                      [ngModel]="selectedGroupFilter"
                      (ngModelChange)="onGroupFilterChanged($event)"
                    >
                      <option value="__ALL__">{{ hub.t('lblAllGroups') }} ({{ totalAvailableCount }})</option>
                      <option
                        *ngFor="let g of groupOptions; trackBy: trackByGroup"
                        [value]="g.key"
                      >{{ g.label }} ({{ g.count }})</option>
                    </select>
                  </div>

                  <div class="gh-field">
                    <label>{{ hub.t('lblSelectSession') }}</label>
                    <div class="gh-row-inline">
                      <select
                        class="gh-input gh-select gh-select-grow"
                        [ngModel]="selectedSessionId"
                        (ngModelChange)="onSessionSelectionChanged($event)"
                      >
                        <option value="">
                          {{ filteredSessionOptions.length > 0 ? hub.t('lblSelectSessionPh') : hub.t('lblNoMoreSessions') }}
                        </option>
                        <option
                          *ngFor="let p of filteredSessionOptions; trackBy: trackByProfile"
                          [value]="p.id"
                        >{{ formatSessionOptionLabel(p) }}</option>
                      </select>
                      <button
                        type="button"
                        class="gh-btn gh-btn-primary gh-btn-shrink-0"
                        [disabled]="!selectedSessionId"
                        (click)="onAddSelectedSession()"
                      >+ {{ hub.t('btnAddSession') }}</button>
                    </div>
                  </div>
                </div>

                <!-- Quick Search to Add -->
                <div class="gh-field" style="margin-top: 12px;">
                  <label>{{ hub.t('lblQuickSearch') }}</label>
                  <input
                    class="gh-input"
                    [(ngModel)]="profileQuery"
                    [placeholder]="hub.t('lblProfileSearchPh')"
                  />
                </div>

                <div class="gh-search-results" *ngIf="profileQuery.trim().length > 0">
                  <div class="gh-empty" *ngIf="quickSearchMatches.length === 0">
                    {{ hub.t('lblSearchNoMatch') }}
                  </div>
                  <div class="gh-profile-row" *ngFor="let p of quickSearchMatches; trackBy: trackByProfile">
                    <div class="gh-profile-meta">
                      <div class="gh-profile-name">
                        <span class="gh-group-tag" *ngIf="p.groupName">{{ p.groupName }}</span>
                        {{ p.name }}
                      </div>
                      <div class="gh-profile-host gh-mono" *ngIf="p.host">{{ p.host }}</div>
                    </div>
                    <button type="button" class="gh-btn gh-btn-sm gh-btn-primary" (click)="onEnableSessionById(p.id)">
                      + {{ hub.t('btnAddSession') }}
                    </button>
                  </div>
                </div>

                <div class="gh-divider"></div>

                <!-- Enabled Sessions List ONLY -->
                <div class="gh-subhead">
                  <span>{{ hub.t('secEnabledSessions') }}</span>
                  <span class="gh-nav-badge">{{ enabledSessions.length }}</span>
                </div>

                <div class="gh-empty" *ngIf="enabledSessions.length === 0">
                  {{ hub.t('lblEmptySelectedSessions') }}
                </div>

                <div class="gh-profile-list" *ngIf="enabledSessions.length > 0">
                  <div class="gh-profile-row" *ngFor="let s of enabledSessions; trackBy: trackByEnabled">
                    <div class="gh-profile-meta">
                      <div class="gh-profile-name">
                        <span class="gh-group-tag" *ngIf="s.groupName">{{ s.groupName }}</span>
                        {{ s.name }}
                      </div>
                      <div class="gh-profile-host gh-mono" *ngIf="s.host">{{ s.host }}</div>
                    </div>
                    <button type="button" class="gh-btn gh-btn-sm gh-btn-danger-ghost" (click)="onDisableSessionById(s.id)">
                      {{ hub.t('btnRemoveSession') }}
                    </button>
                  </div>
                </div>
              </ng-container>
            </div>
          </ng-container>

          <!-- SECTION 5: DIAGNOSTICS & LOGS -->
          <ng-container *ngIf="section === 'diag'">
            <div class="gh-card">
              <div class="gh-card-head">
                <span class="gh-card-title">{{ hub.t('secDiagTools') }}</span>
              </div>

              <div class="gh-field">
                <label>{{ hub.t('lblTestCmd') }}</label>
                <div class="gh-row-inline">
                  <input
                    class="gh-input gh-mono"
                    [(ngModel)]="hub.store.customTestCommand"
                    placeholder="xclock &"
                    (ngModelChange)="hub.save()"
                  />
                  <button type="button" class="gh-btn gh-btn-primary" (click)="hub.runQuickGuiTest()">
                    {{ hub.t('btnLaunchTestGui') }}
                  </button>
                </div>
              </div>

              <div class="gh-actions" style="margin-top: 10px;">
                <button type="button" class="gh-btn" [disabled]="busy" (click)="onProbe()">
                  {{ hub.t('btnProbe') }}
                </button>
                <button type="button" class="gh-btn" (click)="hub.runRemoteDiagnostic()">
                  {{ hub.t('btnRunRemoteDiag') }}
                </button>
              </div>
            </div>

            <div class="gh-card">
              <div class="gh-card-head">
                <span class="gh-card-title">{{ hub.t('secVmGuide') }}</span>
              </div>
              <pre class="gh-code"># Ubuntu / Debian
sudo apt update && sudo apt install -y xauth x11-apps

# CentOS / RHEL / Rocky / Fedora
sudo dnf install -y xorg-x11-xauth xorg-x11-apps

# /etc/ssh/sshd_config
X11Forwarding yes
X11UseLocalhost yes
# sudo systemctl restart sshd</pre>
            </div>

            <div class="gh-card">
              <div class="gh-card-head">
                <span class="gh-card-title">{{ hub.t('secLogs') }}</span>
                <div class="gh-actions">
                  <button type="button" class="gh-btn gh-btn-sm" (click)="copyLogs()">{{ hub.t('btnCopyLogs') }}</button>
                  <button type="button" class="gh-btn gh-btn-sm" (click)="hub.clearLogs()">{{ hub.t('btnClearLogs') }}</button>
                </div>
              </div>

              <div class="gh-empty" *ngIf="hub.getLogs().length === 0">{{ hub.t('emptyLogs') }}</div>
              <div class="gh-log-box gh-mono" *ngIf="hub.getLogs().length > 0">
                <div class="gh-log-line" *ngFor="let entry of hub.getLogs()" [ngClass]="'lvl-' + entry.level">
                  <span class="gh-log-time">[{{ entry.time }}]</span>
                  <span class="gh-log-msg">{{ entry.message }}</span>
                </div>
              </div>
            </div>
          </ng-container>
        </div>
      </div>
    </div>
  `,
  styles: [`
    .gh-root {
      padding: 18px 22px 32px;
      color: var(--theme-fg, #e6edf3);
      font-size: 13px;
      max-width: 1060px;
    }
    .gh-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 18px;
      flex-wrap: wrap;
    }
    .gh-title-wrap {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .gh-title {
      margin: 0;
      font-size: 20px;
      font-weight: 600;
    }
    .gh-subtitle {
      opacity: 0.68;
      font-size: 12px;
    }
    .gh-status-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 10px;
      border-radius: 999px;
      font-size: 12px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: rgba(255, 255, 255, 0.05);
    }
    .gh-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #8b949e;
    }
    .state-running .gh-dot, .state-native .gh-dot, .state-external .gh-dot { background: #3fb950; }
    .state-starting .gh-dot { background: #d29922; }
    .state-error .gh-dot { background: #f85149; }

    .gh-seg {
      display: inline-flex;
      border-radius: 8px;
      padding: 2px;
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(255, 255, 255, 0.1);
    }
    .gh-seg button {
      border: none;
      background: transparent;
      color: inherit;
      padding: 4px 10px;
      border-radius: 6px;
      font-size: 12px;
      cursor: pointer;
      opacity: 0.72;
    }
    .gh-seg button.active {
      background: rgba(88, 166, 255, 0.24);
      color: #fff;
      opacity: 1;
    }

    .gh-shell {
      display: grid;
      grid-template-columns: 190px 1fr;
      gap: 16px;
      align-items: start;
    }
    @media (max-width: 780px) {
      .gh-shell { grid-template-columns: 1fr; }
    }
    .gh-nav {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .gh-nav-btn {
      display: flex;
      align-items: center;
      justify-content: space-between;
      border: 1px solid transparent;
      background: rgba(255, 255, 255, 0.03);
      color: inherit;
      padding: 9px 12px;
      border-radius: 9px;
      cursor: pointer;
      text-align: left;
      font-size: 13px;
    }
    .gh-nav-btn:hover {
      background: rgba(255, 255, 255, 0.07);
    }
    .gh-nav-btn.active {
      background: rgba(88, 166, 255, 0.16);
      border-color: rgba(88, 166, 255, 0.35);
      font-weight: 500;
    }
    .gh-nav-badge {
      font-size: 11px;
      padding: 1px 6px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.12);
    }

    .gh-workspace {
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .gh-card {
      background: rgba(255, 255, 255, 0.035);
      border: 1px solid rgba(255, 255, 255, 0.09);
      border-radius: 12px;
      padding: 15px 16px;
    }
    .gh-card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 12px;
      flex-wrap: wrap;
    }
    .gh-card-title {
      font-size: 14px;
      font-weight: 600;
    }
    .gh-subhead {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      font-weight: 600;
      margin-bottom: 10px;
    }
    .gh-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .gh-actions-wrap {
      flex-wrap: wrap;
    }

    .gh-btn {
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(255, 255, 255, 0.06);
      color: inherit;
      padding: 6px 12px;
      border-radius: 8px;
      font-size: 12px;
      cursor: pointer;
      white-space: nowrap;
    }
    .gh-btn:hover:not(:disabled) {
      background: rgba(255, 255, 255, 0.12);
    }
    .gh-btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
    .gh-btn-sm {
      padding: 4px 9px;
      font-size: 11.5px;
    }
    .gh-btn-primary {
      background: rgba(56, 139, 253, 0.32);
      border-color: rgba(88, 166, 255, 0.55);
      color: #fff;
    }
    .gh-btn-primary:hover:not(:disabled) {
      background: rgba(56, 139, 253, 0.48);
    }
    .gh-btn-danger-ghost {
      border-color: rgba(248, 81, 73, 0.4);
      color: #ff7b72;
    }

    .gh-kv-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
      gap: 10px;
    }
    .gh-kv {
      background: rgba(0, 0, 0, 0.18);
      border: 1px solid rgba(255, 255, 255, 0.06);
      border-radius: 8px;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .gh-kv-k {
      font-size: 11px;
      opacity: 0.65;
    }
    .gh-kv-v {
      font-size: 13px;
      font-weight: 500;
      word-break: break-all;
    }

    .gh-runtime-banner {
      padding: 10px 12px;
      border-radius: 9px;
      margin-bottom: 12px;
      background: rgba(210, 153, 34, 0.12);
      border: 1px solid rgba(210, 153, 34, 0.35);
    }
    .gh-runtime-banner.ready {
      background: rgba(63, 185, 80, 0.11);
      border-color: rgba(63, 185, 80, 0.35);
    }
    .gh-runtime-main {
      font-weight: 500;
      margin-bottom: 4px;
    }
    .gh-runtime-path {
      font-size: 11.5px;
      opacity: 0.8;
      word-break: break-all;
    }
    .gh-runtime-verified {
      font-size: 11px;
      opacity: 0.82;
      margin-top: 4px;
      color: #7ee787;
    }

    .gh-progress-wrap {
      margin-bottom: 12px;
    }
    .gh-progress-bar {
      height: 6px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.1);
      overflow: hidden;
    }
    .gh-progress-fill {
      height: 100%;
      background: #58a6ff;
      transition: width 150ms ease;
    }
    .gh-progress-text {
      font-size: 11px;
      opacity: 0.78;
      margin-top: 4px;
    }

    .gh-alert {
      margin-top: 10px;
      padding: 8px 11px;
      border-radius: 8px;
      font-size: 12px;
      word-break: break-word;
    }
    .gh-alert-error {
      background: rgba(248, 81, 73, 0.14);
      border: 1px solid rgba(248, 81, 73, 0.4);
      color: #ffa198;
    }
    .gh-alert-ok {
      background: rgba(63, 185, 80, 0.14);
      border: 1px solid rgba(63, 185, 80, 0.38);
      color: #7ee787;
    }
    .gh-alert-warn {
      background: rgba(210, 153, 34, 0.14);
      border: 1px solid rgba(210, 153, 34, 0.4);
      color: #f2cc60;
    }

    .gh-divider {
      height: 1px;
      background: rgba(255, 255, 255, 0.08);
      margin: 14px 0;
    }
    .gh-grid-2 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
      gap: 12px;
      margin-top: 10px;
    }
    .gh-picker-stack {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .gh-field {
      display: flex;
      flex-direction: column;
      gap: 5px;
      min-width: 0;
    }
    .gh-field label {
      font-size: 12px;
      opacity: 0.85;
    }
    .gh-input {
      width: 100%;
      min-width: 0;
      box-sizing: border-box;
      padding: 6px 10px;
      border-radius: 8px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: rgba(0, 0, 0, 0.28);
      color: inherit;
      font-size: 12.5px;
    }
    /* High-contrast native select & dropdown options for dark themes on Windows Electron */
    select.gh-input {
      color-scheme: dark;
      background-color: #1c2128;
      color: #f0f6fc;
      border-color: rgba(255, 255, 255, 0.2);
      cursor: pointer;
      height: 34px;
      line-height: 1.4;
      text-overflow: ellipsis;
    }
    select.gh-input option,
    select.gh-input optgroup {
      background-color: #1c2128;
      color: #f0f6fc;
    }
    .gh-select-grow {
      flex: 1 1 auto;
      min-width: 0;
    }
    .gh-btn-shrink-0 {
      flex: 0 0 auto;
    }
    .gh-textarea {
      resize: vertical;
      min-height: 64px;
      line-height: 1.45;
    }
    .gh-row-inline {
      display: flex;
      gap: 8px;
      align-items: center;
      min-width: 0;
    }
    .gh-hint {
      font-size: 11.5px;
      opacity: 0.68;
      line-height: 1.45;
    }
    .gh-hint-indent {
      margin-left: 22px;
      margin-top: -4px;
    }

    .gh-checks {
      display: flex;
      flex-direction: column;
      gap: 9px;
      margin-top: 6px;
    }
    .gh-check {
      display: flex;
      align-items: center;
      gap: 8px;
      cursor: pointer;
      font-size: 12.5px;
    }

    .gh-guide p {
      margin: 0 0 7px;
      line-height: 1.55;
      opacity: 0.88;
    }
    .gh-guide p:last-child { margin-bottom: 0; }

    .gh-search-results {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin-top: 8px;
      padding: 8px;
      border-radius: 9px;
      background: rgba(0, 0, 0, 0.22);
      border: 1px solid rgba(255, 255, 255, 0.08);
    }
    .gh-profile-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .gh-profile-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 8px 10px;
      border-radius: 8px;
      background: rgba(0, 0, 0, 0.16);
      border: 1px solid rgba(255, 255, 255, 0.06);
      flex-wrap: wrap;
    }
    .gh-profile-meta {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .gh-profile-name {
      font-weight: 500;
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .gh-group-tag {
      font-size: 11px;
      padding: 1px 6px;
      border-radius: 5px;
      background: rgba(88, 166, 255, 0.16);
      border: 1px solid rgba(88, 166, 255, 0.32);
      color: #a5d6ff;
      font-weight: 400;
    }
    .gh-profile-host { font-size: 11.5px; opacity: 0.68; }

    .gh-code {
      margin: 0;
      padding: 10px 12px;
      border-radius: 8px;
      background: rgba(0, 0, 0, 0.3);
      border: 1px solid rgba(255, 255, 255, 0.08);
      font-size: 12px;
      overflow-x: auto;
      line-height: 1.5;
    }
    .gh-log-box {
      max-height: 280px;
      overflow-y: auto;
      padding: 10px 12px;
      border-radius: 8px;
      background: rgba(0, 0, 0, 0.3);
      border: 1px solid rgba(255, 255, 255, 0.08);
      font-size: 11.5px;
      line-height: 1.5;
    }
    .gh-log-line { display: flex; gap: 8px; }
    .gh-log-time { opacity: 0.55; flex: 0 0 auto; }
    .gh-log-msg { word-break: break-word; }
    .lvl-warn .gh-log-msg { color: #f2cc60; }
    .lvl-error .gh-log-msg { color: #ffa198; }

    .gh-empty {
      opacity: 0.65;
      font-size: 12.5px;
      padding: 6px 0;
    }
    .gh-mono {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
  `],
})
export class GuiHubSettingsTabComponent implements OnInit, OnDestroy {
  section: SettingsSection = 'status'
  status!: XServerStatusSnapshot
  runtime!: RuntimeInfo
  sshProfiles: SavedSshProfileItem[] = []
  enabledSessions: EnabledSessionItem[] = []
  groupOptions: GroupOptionItem[] = []
  filteredSessionOptions: SavedSshProfileItem[] = []
  totalAvailableCount = 0
  selectedGroupFilter = '__ALL__'
  selectedSessionId = ''
  profileQuery = ''
  lastProbe: X11ProbeResult | null = null
  progress: ProvisionProgress | null = null
  busy = false

  private sub: Subscription | null = null

  constructor(
    public hub: GuiHubService,
    private notifications: NotificationsService,
    private cdr: ChangeDetectorRef,
    private ngZone: NgZone,
  ) {}

  ngOnInit(): void {
    this.refreshAll()
    this.sub = this.hub.stateChanged$.subscribe(() => {
      this.ngZone.run(() => {
        this.refreshAll()
      })
    })
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe()
  }

  refreshAll(): void {
    this.status = this.hub.getStatus()
    this.runtime = this.hub.getRuntimeInfo()
    this.refreshProfiles()
    this.cdr.detectChanges()
  }

  refreshProfiles(): void {
    this.sshProfiles = this.hub.getSavedSshProfiles()
    this.enabledSessions = this.hub.getEnabledSessionEntries()
    this.rebuildPickerOptions()
  }

  private rebuildPickerOptions(): void {
    const enabledSet = new Set(this.enabledSessions.map(s => s.id))
    const unselected = this.sshProfiles.filter(p => !enabledSet.has(p.id))
    this.totalAvailableCount = unselected.length

    const groupCounts = new Map<string, number>()
    let hasAnyUngrouped = false
    let ungroupedAvailable = 0

    for (const p of this.sshProfiles) {
      const isAvail = !enabledSet.has(p.id)
      if (p.groupName) {
        groupCounts.set(p.groupName, (groupCounts.get(p.groupName) || 0) + (isAvail ? 1 : 0))
      } else {
        hasAnyUngrouped = true
        if (isAvail) ungroupedAvailable++
      }
    }

    const nextGroups: GroupOptionItem[] = Array.from(groupCounts.entries())
      .sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true, sensitivity: 'base' }))
      .map(([key, count]) => ({ key, label: key, count }))

    if (hasAnyUngrouped) {
      nextGroups.push({
        key: '__UNGROUPED__',
        label: this.hub.t('lblUngrouped'),
        count: ungroupedAvailable,
      })
    }

    this.groupOptions = nextGroups

    if (
      this.selectedGroupFilter !== '__ALL__' &&
      !this.groupOptions.some(g => g.key === this.selectedGroupFilter)
    ) {
      this.selectedGroupFilter = '__ALL__'
    }

    this.filteredSessionOptions = unselected
      .filter(p => {
        if (this.selectedGroupFilter === '__ALL__') return true
        if (this.selectedGroupFilter === '__UNGROUPED__') return !p.groupName
        return p.groupName === this.selectedGroupFilter
      })
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))

    if (
      this.selectedSessionId &&
      !this.filteredSessionOptions.some(p => p.id === this.selectedSessionId)
    ) {
      this.selectedSessionId = ''
    }
  }

  trackByGroup(_index: number, item: GroupOptionItem): string {
    return item.key
  }

  trackByProfile(_index: number, item: SavedSshProfileItem): string {
    return item.id
  }

  trackByEnabled(_index: number, item: EnabledSessionItem): string {
    return item.id
  }

  formatSessionOptionLabel(p: SavedSshProfileItem): string {
    const groupPrefix =
      this.selectedGroupFilter === '__ALL__' && p.groupName ? `[${p.groupName}] ` : ''
    return p.host ? `${groupPrefix}${p.name} (${p.host})` : `${groupPrefix}${p.name}`
  }

  get quickSearchMatches(): SavedSshProfileItem[] {
    const q = this.profileQuery.trim().toLowerCase()
    if (!q) return []
    const enabledSet = new Set(this.enabledSessions.map(s => s.id))
    return this.sshProfiles
      .filter(p => {
        if (enabledSet.has(p.id)) return false
        return (
          p.name.toLowerCase().includes(q) ||
          p.host.toLowerCase().includes(q) ||
          p.groupName.toLowerCase().includes(q)
        )
      })
      .slice(0, 8)
  }

  onGroupFilterChanged(nextGroup: string): void {
    this.selectedGroupFilter = nextGroup || '__ALL__'
    this.selectedSessionId = ''
    this.rebuildPickerOptions()
    this.cdr.detectChanges()
  }

  onSessionSelectionChanged(nextId: string): void {
    this.selectedSessionId = nextId || ''
    this.cdr.detectChanges()
  }

  onAddSelectedSession(): void {
    if (!this.selectedSessionId) return
    const id = this.selectedSessionId
    this.selectedSessionId = ''
    this.onEnableSessionById(id)
  }

  onEnableSessionById(profileId: string): void {
    this.hub.setProfilePolicy(profileId, 'enabled')
    this.refreshProfiles()
    this.cdr.detectChanges()
  }

  onDisableSessionById(profileId: string): void {
    this.hub.setProfilePolicy(profileId, 'disabled')
    this.refreshProfiles()
    this.cdr.detectChanges()
  }

  onClearAllSessions(): void {
    this.hub.clearAllEnabledSessions()
    this.refreshProfiles()
    this.cdr.detectChanges()
  }

  get stateLabel(): string {
    if (this.hub.isProvisioning()) {
      return `${this.hub.t('stateDownloading')} (${this.status.provisionPercent}%)`
    }
    switch (this.status.state) {
      case 'running': return this.hub.t('stateRunning')
      case 'starting': return this.hub.t('stateStarting')
      case 'external': return this.hub.t('stateExternal')
      case 'native': return this.hub.t('stateNative')
      case 'error': return this.hub.t('stateError')
      default: return this.hub.t('stateStopped')
    }
  }

  get activeProgress(): ProvisionProgress | null {
    if (this.progress) return this.progress
    if (this.hub.isProvisioning()) {
      return {
        phase: this.status.provisionState === 'idle' || this.status.provisionState === 'failed'
          ? 'downloading'
          : this.status.provisionState,
        percent: this.status.provisionPercent,
        detail: this.status.provisionDetail || '',
        source: this.status.provisionSource || undefined,
      }
    }
    return null
  }

  get mirrorPrefixesText(): string {
    return (this.hub.store.mirrorPrefixes || []).join('\n')
  }

  onMirrorsChange(text: string): void {
    this.hub.store.mirrorPrefixes = text
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean)
    this.hub.save()
  }

  onResetMirrors(): void {
    this.hub.store.mirrorPrefixes = [...DEFAULT_HTTPS_MIRRORS]
    this.hub.save()
    this.refreshAll()
  }

  async onAutoDownload(): Promise<void> {
    this.busy = true
    this.cdr.detectChanges()
    try {
      const ok = await this.hub.autoProvisionRuntime(false)
      if (ok && !this.hub.isActive() && this.hub.store.startupMode === 'auto') {
        await this.hub.start(true)
      }
    } finally {
      this.busy = false
      this.refreshAll()
    }
  }

  get endpointText(): string {
    if (this.status.port) return `127.0.0.1:${this.status.port}`
    if (this.status.state === 'native' && this.status.binaryPath) return this.status.binaryPath
    return '—'
  }

  get runtimeSummary(): string {
    if (this.runtime.source === 'native') {
      return this.hub.t('runtimeNative', { platform: process.platform })
    }
    if (this.runtime.installed) {
      return this.hub.t('runtimeReady', {
        source: this.runtime.source,
        files: this.runtime.fileCount,
        size: this.runtime.totalSizeMB,
      })
    }
    return this.hub.t('runtimeMissing')
  }

  onPathChanged(): void {
    this.hub.save()
    this.refreshAll()
  }

  async onStart(): Promise<void> {
    this.busy = true
    this.cdr.detectChanges()
    try {
      await this.hub.start(false)
    } finally {
      this.busy = false
      this.refreshAll()
    }
  }

  onStop(): void {
    this.hub.stop(false)
    this.refreshAll()
  }

  async onRestart(): Promise<void> {
    this.busy = true
    this.cdr.detectChanges()
    try {
      await this.hub.restart(false)
    } finally {
      this.busy = false
      this.refreshAll()
    }
  }

  async onProbe(): Promise<void> {
    this.busy = true
    this.cdr.detectChanges()
    try {
      const res = await this.hub.probeCurrentEndpoint()
      this.lastProbe = res
      if (res.reachable && !res.accessDenied) {
        this.notifications.info(
          this.hub.t('notifProbeOk', { endpoint: res.endpoint, ms: res.latencyMs, detail: res.detail }),
        )
      } else if (res.accessDenied) {
        this.notifications.error(this.hub.t('notifProbeDenied', { endpoint: res.endpoint }))
      } else {
        this.notifications.error(this.hub.t('notifProbeFail', { endpoint: res.endpoint, detail: res.detail }))
      }
    } finally {
      this.busy = false
      this.refreshAll()
    }
  }

  private async pickFilePath(filters: Array<{ name: string; extensions: string[] }>): Promise<string | null> {
    const dialog = tryGetElectronDialog()
    if (dialog) {
      const res = await dialog.showOpenDialog({
        properties: ['openFile'],
        filters,
      })
      if (!res?.canceled && Array.isArray(res?.filePaths) && res.filePaths[0]) {
        return res.filePaths[0]
      }
      return null
    }

    return new Promise(resolve => {
      const input = document.createElement('input')
      input.type = 'file'
      if (filters.length > 0) {
        input.accept = filters.flatMap(f => f.extensions.map(e => `.${e}`)).join(',')
      }
      input.onchange = () => {
        const file: any = input.files?.[0]
        resolve(file?.path || null)
      }
      input.click()
    })
  }

  private async pickFolderPath(): Promise<string | null> {
    const dialog = tryGetElectronDialog()
    if (dialog) {
      const res = await dialog.showOpenDialog({
        properties: ['openDirectory'],
      })
      if (!res?.canceled && Array.isArray(res?.filePaths) && res.filePaths[0]) {
        return res.filePaths[0]
      }
      return null
    }
    if (this.hub.platform?.pickDirectory) {
      return (await this.hub.platform.pickDirectory()) || null
    }
    return null
  }

  async onImportZip(): Promise<void> {
    const filePath = await this.pickFilePath([{ name: 'Portable ZIP Archive', extensions: ['zip'] }])
    if (!filePath) return

    this.busy = true
    this.progress = { phase: 'extracting', percent: 5, detail: filePath }
    this.cdr.detectChanges()
    try {
      const bin = await this.hub.importZip(filePath, p => {
        this.ngZone.run(() => {
          this.progress = p
          this.cdr.detectChanges()
        })
      })
      this.notifications.info(this.hub.t('notifImported', { bin }))
    } catch (err: any) {
      this.notifications.error(this.hub.t('notifImportFailed', { err: err?.message || String(err) }))
    } finally {
      this.busy = false
      setTimeout(() => {
        this.progress = null
        this.refreshAll()
      }, 800)
    }
  }

  async onImportFolder(): Promise<void> {
    const folder = await this.pickFolderPath()
    if (!folder) return

    this.busy = true
    this.progress = { phase: 'extracting', percent: 20, detail: folder }
    this.cdr.detectChanges()
    try {
      const bin = await this.hub.importFolder(folder, p => {
        this.ngZone.run(() => {
          this.progress = p
          this.cdr.detectChanges()
        })
      })
      this.notifications.info(this.hub.t('notifImported', { bin }))
    } catch (err: any) {
      this.notifications.error(this.hub.t('notifImportFailed', { err: err?.message || String(err) }))
    } finally {
      this.busy = false
      setTimeout(() => {
        this.progress = null
        this.refreshAll()
      }, 800)
    }
  }

  async onPickCustomBinary(): Promise<void> {
    const filePath = await this.pickFilePath([
      { name: 'X Server Executable', extensions: ['exe'] },
      { name: 'All Files', extensions: ['*'] },
    ])
    if (!filePath) return
    this.hub.store.customBinaryPath = filePath
    this.hub.save()
    this.refreshAll()
  }

  async onDownloadUrl(): Promise<void> {
    const url = this.hub.store.portableDownloadUrl.trim()
    if (!url) return

    this.busy = true
    this.progress = { phase: 'downloading', percent: 5, detail: url }
    this.cdr.detectChanges()
    try {
      const bin = await this.hub.downloadFromUrl(url, p => {
        this.ngZone.run(() => {
          this.progress = p
          this.cdr.detectChanges()
        })
      })
      this.notifications.info(this.hub.t('notifImported', { bin }))
    } catch (err: any) {
      this.notifications.error(this.hub.t('notifImportFailed', { err: err?.message || String(err) }))
    } finally {
      this.busy = false
      setTimeout(() => {
        this.progress = null
        this.refreshAll()
      }, 900)
    }
  }

  onRemoveManaged(): void {
    this.hub.cleanManagedRuntime()
    this.refreshAll()
  }

  copyLogs(): void {
    const text = this.hub.getLogs().map(e => `[${e.time}] [${e.level.toUpperCase()}] ${e.message}`).join('\n')
    if (navigator?.clipboard?.writeText) {
      void navigator.clipboard.writeText(text)
      this.notifications.notice(this.hub.t('notifLogsCopied'))
    }
  }
}

@Injectable()
export class GuiHubSettingsTabProvider extends SettingsTabProvider {
  id = 'gui-hub'
  icon = 'desktop'
  title = 'GUI Hub'
  weight = 5

  getComponentType(): any {
    return GuiHubSettingsTabComponent
  }
}

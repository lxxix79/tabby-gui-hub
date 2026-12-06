# Project Instructions for AI Coding Agents

## Overview
`tabby-gui-hub` (**GUI Hub**) is a Tabby terminal plugin written in TypeScript + Angular that brings MobaXterm-style X11 GUI forwarding to Tabby without requiring administrator privileges or third-party X server installers.
- **Package / Plugin Folder Name**: Must keep the `tabby-` prefix (`tabby-gui-hub`).
- **UI Brand Name**: `GUI Hub` (bilingual `zh` / `en`).

## Architecture
- `src/shims.d.ts`: Lightweight ambient TypeScript declarations for host-provided modules (`@angular/*`, `rxjs`, `tabby-*`). Do NOT add `tabby-*` to `peerDependencies` in `package.json`, as that triggers Angular 15 ERESOLVE and Electron binary download hangs during `npm install`.
- `src/types.ts`: Configuration interfaces (`GuiHubConfig`, `RuntimeInfo`, `XServerStatus`, etc.), defaults (`DEFAULT_GUI_HUB_CONFIG`), and `getGuiHubConfig()` helper under `config.store.guiHub`.
- `src/i18n.ts`: Built-in Chinese (`zh`) and English (`en`) translation dictionary (`tr(lang, key, params)`).
- `src/zip-extract.ts`: Pure Node.js ZIP archive extractor using built-in `zlib` with Zip-Slip path traversal guards.
- `src/x11-utils.ts`: TCP & Unix socket probes, X11 handshake probe, free display scanner, portable X server binary locator (`vcxsrv.exe`, `XWin_MobaX.exe`, `XWin.exe`, `Xming.exe`), and CLI argument builder.
- `src/network.ts`: Zero-dependency secure HTTPS downloader with HTTP/HTTPS `CONNECT` proxy tunneling (`HTTPS_PROXY`/`HTTP_PROXY`/custom proxy), streaming SHA-256 calculation, redirect handling, and 150 MB size cap.
- `src/runtime-provisioner.ts`: Zero-admin portable runtime setup: GitHub-Direct-first → HTTPS-only mirror failover with strict SHA-256 verification (pinned SHA-256 > GitHub Direct manifest > 2-mirror consensus), PE header validation, plus local `.zip` / folder import.
- `.github/workflows/build-runtime.yml`: GitHub Actions workflow that unpacks official `marchaesen/vcxsrv` on a runner and publishes `vcxsrv-portable-win64.zip` + `manifest.json` (with SHA-256) to the `runtime-vcxsrv-latest` release.
- `src/xserver.service.ts`: Core `GuiHubService` managing `child_process.spawn` lifecycle, PID recovery file, `config.store.ssh.x11Display` + `process.env.DISPLAY` sync (`127.0.0.1:<N>.0` to avoid IPv6 `::1` localhost bugs), SSH batch X11 enablement, active-tab GUI diagnostics, and clean shutdown on Tabby exit.
- `src/x11-ssh.decorator.ts`: `TerminalDecorator` enabling `profile.options.x11 = true` on SSH tabs according to global/per-profile rules, triggering on-demand X server launch, and passively surfacing actionable X11 error hints.
- `src/toolbar.provider.ts`: Native Tabby toolbar button (`ToolbarButtonProvider`) with dynamic submenu for X server status, start/stop/restart, auto-X11 toggle, quick GUI test, and opening Settings.
- `src/config.ts`: `GuiHubConfigProvider` and `GuiHubHotkeyProvider` (`Ctrl-Shift-X`, `Ctrl-Alt-X`).
- `src/settings.component.ts`: Tabby Settings tab (`SettingsTabProvider`) with 4 sections (Status & Portable Runtime, X Server Options, SSH & Profiles, Diagnostics & Logs).
- `src/index.ts`: Angular `NgModule` entry point initializing `GuiHubService`.

## Build, Deploy & Privacy Rules
- **Sensitive Info**: Never hardcode personal GitHub usernames, author names, local home paths, or `NPM_TOKEN` into tracked files. Keep `.env` strictly out of Git (`.gitignore`) and npm tarballs (`.npmignore` + `package.json` `"files"`).
- **Commands**:
  - `npm run apply:env`: Syncs non-secret metadata from `.env` into `package.json` and `LICENSE`.
  - `npm run reset:env`: Resets metadata back to generic placeholders.
  - `npm run check:secrets`: Scans for tracked `.env`/`.npmrc`, leaked tokens, and hardcoded personal paths.
  - `npm run typecheck`: Runs `tsc --noEmit`.
  - `npm run build`: Bundles `src/index.ts` into `dist/index.js` via Webpack.
  - `npm run deploy`: Builds and copies `package.json` + `dist/index.js` to the local Tabby plugins directory.

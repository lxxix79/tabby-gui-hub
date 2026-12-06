# tabby-gui-hub

MobaXterm-style **X11 GUI Forwarding Hub** for [Tabby](https://tabby.sh/) — run Linux VM GUI applications (`xeyes`, `xclock`, `gedit`, `virt-manager`, `matplotlib`, `wireshark`, etc.) directly on your desktop **without administrator privileges or installing third-party X server software**.

## How It Works (Zero-Admin Silent Auto-Download Portable X Server)

Just like MobaXterm Portable extracts and launches its own embedded X server inside a user-writable directory, **GUI Hub** ships as a lightweight pure-JS Tabby plugin (~95 KB, zero GPL binaries inside npm/Git) and manages a portable **VcXsrv** runtime inside your user directory (`~/.config/tabby/gui-hub/vcxsrv/` by default — no registry writes, no UAC prompt, no installer required):

1. **Silent Post-Install Auto-Download with Cryptographic Verification**:
   - Right after the plugin is installed and Tabby starts on Windows, GUI Hub silently downloads the portable VcXsrv `.zip` in the background (non-blocking, no popups) and automatically starts it once ready.
   - **GitHub Direct First → Safe HTTPS Mirror Failover**: Always tries official GitHub Releases first (`https://github.com/<owner>/<repo>/releases/download/runtime-vcxsrv-latest/`). Only if GitHub Direct is unreachable does it fail over to HTTPS-only mirrors (`https://ghfast.top/`, `https://gh-proxy.com/`, `https://ghproxy.net/` — customizable).
   - **Defense-in-Depth Mirror Security**:
     - Enforces **HTTPS-only** (`rejectUnauthorized: true`) for all built-in sources and mirrors.
     - Enforces streaming **SHA-256 verification** before extracting: prioritizes **Pinned SHA-256** (zero-trust mirrors), then **GitHub Direct `manifest.json`**, and when GitHub Direct is completely blocked requires **2-independent-HTTPS-mirror consensus** (in strict mode, ON by default). Any mismatch or HTML error page is immediately deleted and rejected.
     - Validates ZIP structure (Zip-Slip path traversal guard), 150 MB size cap, and Windows PE (`MZ`) executable header on `vcxsrv.exe`.
     - Supports **HTTP/HTTPS proxies** (inherits `HTTPS_PROXY`/`HTTP_PROXY` or custom proxy in Settings).
   - **Automated Runtime Repack Workflow**: [`.github/workflows/build-runtime.yml`](.github/workflows/build-runtime.yml) unpacks official `marchaesen/vcxsrv` on GitHub Actions (without running the installer) and publishes `vcxsrv-portable-win64.zip` + `manifest.json` (with SHA-256) to the `runtime-vcxsrv-latest` GitHub Release.
   - **Offline Fallback**: Also supports local `.zip` import (pure Node.js extractor), extracted folder import, or pointing to any existing portable binary (`vcxsrv.exe`, `XWin_MobaX.exe`, `XWin.exe`, `Xming.exe`).
   - On **Linux / macOS**, automatically detects your native `$DISPLAY` / XWayland / XQuartz socket.
2. **Automatic Tabby SSH X11 Wiring**:
   - Automatically syncs Tabby's `ssh.x11Display` and `process.env.DISPLAY` to `127.0.0.1:<display>.0` (explicitly using IPv4 `127.0.0.1` to prevent Node.js `localhost` → `::1` `ECONNREFUSED` bugs on Windows).
   - Automatically enables `options.x11 = true` on SSH tabs (with global & per-profile overrides: `Inherit` / `Enabled` / `Disabled`, plus one-click batch enable for all saved SSH profiles).
3. **MobaXterm-Style Controls & Diagnostics**:
   - Native **Top Toolbar X11 Button** with live status, Start/Stop/Restart, Auto-X11 toggle, Quick GUI Test, and Settings shortcut.
   - Built-in **TCP + X11 Handshake Probe**, **Remote VM Diagnostic Runner** (`$DISPLAY` + `xauth` + `sshd_config` check), passive SSH X11 error assistant, and live X server log viewer.
   - **Bilingual UI**: Switch between 简体中文 and English live in Settings.

## Installation

1. Open Tabby **Settings → Plugins**.
2. Search for `tabby-gui-hub` and click **Install** (or build locally and run `npm run deploy`).
3. Restart Tabby.

## Preparing Portable VcXsrv (Without Admin Rights / Without Running Installer)

If your Windows workstation cannot run `.installer.exe` files:

- **Option A — Online Portable ZIP**: In **Settings → GUI Hub → Portable Runtime**, enter a portable VcXsrv `.zip` URL (e.g., from a portable archive or your internal mirror) and click **Download & Extract**.
- **Option B — Offline / Air-Gapped Extraction**:
  1. On any machine with 7-Zip (or portable 7-Zip), download the official `vcxsrv-64.<version>.installer.exe` from [marchaesen/vcxsrv](https://github.com/marchaesen/vcxsrv/releases).
  2. Right-click the `.exe` → **7-Zip → Extract to folder** (do **not** run the installer).
  3. Pack the extracted folder (containing `vcxsrv.exe` and its DLLs) as a `.zip` (or copy the folder directly).
  4. In Tabby **Settings → GUI Hub**, click **Import Portable .zip** or **Import Extracted Folder**. It will be placed into `~/.config/tabby/gui-hub/vcxsrv/`.

## Remote Linux VM Prerequisites

Your remote Linux VM needs `xauth` and `X11Forwarding yes` in `/etc/ssh/sshd_config`:

```bash
# Ubuntu / Debian
sudo apt update && sudo apt install -y xauth x11-apps

# CentOS / RHEL / Rocky / Fedora
sudo dnf install -y xorg-x11-xauth xorg-x11-apps

# Ensure sshd allows X11 forwarding
sudo grep -E '^#?X11Forwarding' /etc/ssh/sshd_config
# Should have: X11Forwarding yes  (and X11UseLocalhost yes)
# If changed: sudo systemctl restart sshd
```

Then simply open an SSH tab in Tabby and run any GUI command:

```bash
xeyes &
# or xclock, gedit, virt-manager, firefox, python3 plot.py ...
```

## Hotkeys

- `Ctrl+Shift+X` — Start / Stop Portable X Server
- `Ctrl+Alt+X` — Run X11 Diagnostic Check in Active SSH Tab

## Local Setup & Safe `.env` Workflow

Sensitive credentials (`NPM_TOKEN`) and personal settings (`TABBY_PLUGIN_DIR`) are managed exclusively via `.env` (strictly ignored by Git and npm) and are **never** written into repository files or build artifacts.

> **Privacy note:** `PACKAGE_NAME`, `GITHUB_USERNAME`, `GITHUB_REPO`, and `AUTHOR_NAME` are written into `package.json` and `LICENSE` by `npm run apply:env` and **will be public** on GitHub and npm. Use a public handle instead of a private real name or email.

```bash
# 1. Create your local .env from the template
cp .env.example .env
# Edit .env and fill in GITHUB_USERNAME / GITHUB_REPO / PACKAGE_NAME / NPM_TOKEN

# 2. Apply non-secret metadata (package name, author, repo URLs)
npm run apply:env

# 3. Enable local pre-commit secret check hook (after `git init`)
npm run setup:hooks

# 4. Install, verify secrets, typecheck, and build
npm install
npm run check:secrets
npm run typecheck
npm run build

# 5. Deploy directly to your local Tabby plugins folder
npm run deploy
```

### Publishing Safely (Fully Automated GitHub → npm)

- **Option A — GitHub Actions Auto-Publish (Recommended, Zero Manual Steps)**:
  - Ensure `NPM_TOKEN` is set in GitHub Actions Secrets (or configure npm OIDC Trusted Publishing).
  - Release by pushing a version tag:
    ```bash
    git tag v1.0.0
    git push origin main --follow-tags
    ```
  - [`.github/workflows/publish.yml`](.github/workflows/publish.yml) automatically handles everything in one pipeline:
    1. Checks if the `runtime-vcxsrv-latest` GitHub Release already exists — if not, automatically unpacks official `marchaesen/vcxsrv` into `vcxsrv-portable-win64.zip` + `manifest.json` (with SHA-256) and publishes it.
    2. Automatically pins that verified SHA-256 into `package.json` before building so mirror failovers are zero-trust.
    3. Typechecks, builds, publishes the ~105 KB plugin to **npm**, and creates the versioned **GitHub Release**.
  - *(Optional)* You can also run [`.github/workflows/build-runtime.yml`](.github/workflows/build-runtime.yml) standalone later if you ever want to upgrade VcXsrv without bumping the plugin version.
- **Option B — Local Publish Using `.env`**:
  ```bash
  npm run publish:local
  ```
  Uses an ephemeral `.npmrc` in the OS temp directory and wipes it immediately afterwards.

## License

MIT

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadDotEnv } from './env-loader.mjs'

const cwd = process.cwd()
const env = loadDotEnv(cwd)
const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'))
const pluginFolderName = (pkg.name || 'tabby-gui-hub').replace(/^@[^/]+\//, '')

function getDefaultPluginDir() {
  const platform = process.platform
  if (platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    return path.join(appData, 'tabby', 'plugins', 'node_modules', pluginFolderName)
  }
  if (platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'tabby', 'plugins', 'node_modules', pluginFolderName)
  }
  return path.join(os.homedir(), '.config', 'tabby', 'plugins', 'node_modules', pluginFolderName)
}

const targetDir = (env.TABBY_PLUGIN_DIR || '').trim() || getDefaultPluginDir()
const targetDistDir = path.join(targetDir, 'dist')
const builtEntry = path.join(cwd, 'dist', 'index.js')

if (!fs.existsSync(builtEntry)) {
  console.error('[deploy] dist/index.js not found. Run `npm run build` first.')
  process.exit(1)
}

fs.mkdirSync(targetDistDir, { recursive: true })
fs.copyFileSync(path.join(cwd, 'package.json'), path.join(targetDir, 'package.json'))
fs.copyFileSync(builtEntry, path.join(targetDistDir, 'index.js'))

console.log(`[deploy] Copied package.json and dist/index.js to: ${targetDir}`)
console.log('[deploy] Restart Tabby to load the updated plugin.')

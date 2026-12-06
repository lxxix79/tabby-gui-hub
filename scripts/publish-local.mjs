import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadDotEnv } from './env-loader.mjs'

const cwd = process.cwd()
const env = loadDotEnv(cwd)
const token = (process.env.NPM_TOKEN || env.NPM_TOKEN || '').trim()

if (!token) {
  console.error('[publish:local] Missing NPM_TOKEN in .env or environment variables.')
  process.exit(1)
}

const isWin = process.platform === 'win32'
const npmCmd = isWin ? 'npm.cmd' : 'npm'
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-gh-npm-'))
const tmpNpmrc = path.join(tmpDir, '.npmrc')

try {
  // Store token strictly in an ephemeral temp file outside the repository
  fs.writeFileSync(tmpNpmrc, `//registry.npmjs.org/:_authToken=${token}\n`, { mode: 0o600 })

  execFileSync(process.execPath, [path.join(cwd, 'scripts', 'check-secrets.mjs'), '--release'], {
    cwd,
    stdio: 'inherit',
  })
  execFileSync(npmCmd, ['publish', '--access', 'public', '--userconfig', tmpNpmrc], {
    cwd,
    stdio: 'inherit',
    shell: isWin,
  })
  console.log('[publish:local] Published successfully.')
} finally {
  // Always wipe the temporary .npmrc
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  } catch {
    // ignore cleanup error
  }
}

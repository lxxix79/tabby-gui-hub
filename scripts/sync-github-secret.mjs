import { spawnSync } from 'node:child_process'
import { loadDotEnv } from './env-loader.mjs'

const cwd = process.cwd()
const env = loadDotEnv(cwd)
const token = (process.env.NPM_TOKEN || env.NPM_TOKEN || '').trim()

if (!token) {
  console.error('[sync:gh-secret] Missing NPM_TOKEN in .env or environment variables.')
  process.exit(1)
}

const ghUser = (env.GITHUB_USERNAME || '').trim()
const pkgName = (env.PACKAGE_NAME || '').trim().replace(/^@[^/]+\//, '')
const ghRepo = (env.GITHUB_REPO || pkgName || '').trim()
const args = ['secret', 'set', 'NPM_TOKEN']
if (ghUser && ghUser !== 'your-github-username' && ghRepo) {
  args.push('-R', `${ghUser}/${ghRepo}`)
}

// Pass token via stdin so it NEVER appears in process args or shell history
const res = spawnSync('gh', args, {
  cwd,
  input: token,
  encoding: 'utf8',
  stdio: ['pipe', 'inherit', 'inherit'],
})

if (res.error) {
  console.error('[sync:gh-secret] Failed to invoke GitHub CLI (`gh`). Ensure `gh` is installed and authenticated (`gh auth login`).')
  process.exit(1)
}
if (res.status !== 0) {
  process.exit(res.status || 1)
}
console.log('[sync:gh-secret] Synced NPM_TOKEN to GitHub Actions Secrets securely.')

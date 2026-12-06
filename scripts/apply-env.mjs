import fs from 'node:fs'
import path from 'node:path'
import { loadDotEnv } from './env-loader.mjs'

const cwd = process.cwd()
const isReset = process.argv.includes('--reset')

const env = isReset ? {} : loadDotEnv(cwd)
const pkgName = isReset ? 'tabby-gui-hub' : (env.PACKAGE_NAME || '').trim()
const ghUser = isReset ? 'your-github-username' : (env.GITHUB_USERNAME || '').trim()
const ghRepo = isReset ? 'tabby-gui-hub' : (env.GITHUB_REPO || '').trim()
const authorName = isReset ? 'your-github-username' : (env.AUTHOR_NAME || env.PLUGIN_AUTHOR || ghUser || '').trim()
const runtimeRepo = isReset ? '' : (env.RUNTIME_RELEASE_REPO || '').trim()
const runtimePinnedSha256 = isReset ? '' : (env.RUNTIME_PINNED_SHA256 || '').trim().toLowerCase()

if (!isReset && !pkgName && !ghUser) {
  console.error('[apply:env] No PACKAGE_NAME or GITHUB_USERNAME found in .env.')
  console.error('Copy .env.example to .env and fill in your metadata first.')
  process.exit(1)
}

// Explicitly ONLY update non-secret metadata. Tokens are NEVER written to repo files.
const pkgPath = path.join(cwd, 'package.json')
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))

const finalPkgName = pkgName || pkg.name || 'tabby-gui-hub'
const finalUser = ghUser || 'your-github-username'
const unscopedName = finalPkgName.replace(/^@[^/]+\//, '')
const finalRepo = ghRepo || unscopedName
const repoBase = `https://github.com/${finalUser}/${finalRepo}`

pkg.name = finalPkgName
pkg.author = authorName || finalUser
pkg.repository = { type: 'git', url: `git+${repoBase}.git` }
pkg.homepage = `${repoBase}#readme`
pkg.bugs = { url: `${repoBase}/issues` }
pkg.guiHubRuntime = {
  repo: runtimeRepo || `${finalUser}/${finalRepo}`,
  tag: pkg.guiHubRuntime?.tag || 'runtime-vcxsrv-latest',
  asset: pkg.guiHubRuntime?.asset || 'vcxsrv-portable-win64.zip',
  manifest: pkg.guiHubRuntime?.manifest || 'manifest.json',
  sha256: /^[a-f0-9]{64}$/.test(runtimePinnedSha256) ? runtimePinnedSha256 : '',
}

fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')

const licensePath = path.join(cwd, 'LICENSE')
if (fs.existsSync(licensePath) && (authorName || ghUser)) {
  const lic = fs.readFileSync(licensePath, 'utf8')
  const updatedLic = lic.replace(
    /Copyright \(c\) (\d{4}) .*/,
    `Copyright (c) $1 ${authorName || finalUser}`,
  )
  fs.writeFileSync(licensePath, updatedLic, 'utf8')
}

console.log(
  `[apply:env] ${isReset ? 'Reset' : 'Updated'} package.json & LICENSE (name=${pkg.name}, repo=${finalUser}/${finalRepo}, author=${pkg.author}).`,
)
console.log('[apply:env] Secrets in .env were NOT touched or copied into any tracked file.')

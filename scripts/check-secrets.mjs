import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const cwd = process.cwd()
const isReleaseCheck = process.argv.includes('--release')
const violations = []

// 1. Check if sensitive files are tracked in Git
try {
  const tracked = execSync('git ls-files', { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    .split(/\r?\n/)
    .filter(Boolean)

  for (const file of tracked) {
    const base = path.basename(file)
    if (
      (base === '.env' || (base.startsWith('.env.') && base !== '.env.example')) ||
      base === '.npmrc' ||
      base.endsWith('.pem') ||
      base.endsWith('.key')
    ) {
      violations.push(`Sensitive file is tracked by Git: ${file}`)
    }
  }
} catch {
  // Not a git repo yet; proceed to static scan
}

// 2. Verify .gitignore protects .env & .npmrc
const gitignorePath = path.join(cwd, '.gitignore')
if (fs.existsSync(gitignorePath)) {
  const gi = fs.readFileSync(gitignorePath, 'utf8')
  if (!/^\s*\.env\s*$/m.test(gi)) {
    violations.push('.gitignore is missing `.env` ignore rule')
  }
  if (!/^\s*\.npmrc\s*$/m.test(gi)) {
    violations.push('.gitignore is missing `.npmrc` ignore rule')
  }
} else {
  violations.push('Missing .gitignore file')
}

// 3. Scan publishable & source files for leaked tokens, private keys, and local paths
const SECRET_PATTERNS = [
  { name: 'npm access token', regex: /\bnpm_[A-Za-z0-9]{20,}\b/ },
  { name: 'GitHub classic PAT', regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: 'GitHub fine-grained PAT', regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: 'Hardcoded npm _authToken', regex: /_authToken\s*=\s*(?!\$\{)[^\s"'`]{12,}/ },
  { name: 'Hardcoded NPM_TOKEN assignment', regex: /^\s*(?:export\s+)?NPM_TOKEN\s*=\s*(?!\s*$)(?!\$\{)[^\s#]{8,}/m },
  { name: 'Private key block', regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  {
    name: 'Hardcoded local user home path',
    regex: /(?:\/home\/|\/Users\/|[A-Za-z]:\\Users\\)(?!<|your|user\b|username\b|example\b|\$|%)[A-Za-z0-9._-]{2,}/,
  },
]

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'runtime-cache', 'vcxsrv'])
const SKIP_FILES = new Set(['.env', '.env.local', 'check-secrets.mjs', 'package-lock.json'])

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walk(full)
      continue
    }
    if (SKIP_FILES.has(entry.name) || (entry.name.startsWith('.env.') && entry.name !== '.env.example')) {
      continue
    }
    const stat = fs.statSync(full)
    if (stat.size > 2 * 1024 * 1024) continue
    const text = fs.readFileSync(full, 'utf8')
    const rel = path.relative(cwd, full)
    for (const pat of SECRET_PATTERNS) {
      if (pat.regex.test(text)) {
        violations.push(`Potential ${pat.name} detected in: ${rel}`)
      }
    }
  }
}

walk(cwd)

// 4. Optional release check: ensure placeholder metadata was replaced before publishing
if (isReleaseCheck) {
  const pkgPath = path.join(cwd, 'package.json')
  if (fs.existsSync(pkgPath)) {
    const pkgText = fs.readFileSync(pkgPath, 'utf8')
    if (pkgText.includes('your-github-username')) {
      violations.push('package.json still contains placeholder "your-github-username" (run `npm run apply:env` first)')
    }
  }
}

if (violations.length > 0) {
  console.error('\n[check:secrets] FAILED! Potential secret leakage or release metadata issue detected:')
  for (const v of violations) {
    console.error(`  - ${v}`)
  }
  process.exit(1)
}

console.log('[check:secrets] OK — No tracked .env files, leaked tokens, or private paths found.')

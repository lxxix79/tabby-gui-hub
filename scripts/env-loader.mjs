import fs from 'node:fs'
import path from 'node:path'

export function loadDotEnv(cwd = process.cwd()) {
  const envPath = path.join(cwd, '.env')
  const result = {}
  if (!fs.existsSync(envPath)) {
    return result
  }
  const content = fs.readFileSync(envPath, 'utf8')
  for (const rawLine of content.replace(/\r\n/g, '\n').split('\n')) {
    let line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('export ')) {
      line = line.slice(7).trim()
    }
    const eqIdx = line.indexOf('=')
    if (eqIdx <= 0) continue
    const key = line.slice(0, eqIdx).trim()
    let val = line.slice(eqIdx + 1).trim()
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1)
    } else {
      const commentIdx = val.indexOf(' #')
      if (commentIdx >= 0) {
        val = val.slice(0, commentIdx).trim()
      }
    }
    result[key] = val
  }
  return result
}

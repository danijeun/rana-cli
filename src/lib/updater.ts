import { execSync, spawnSync } from 'child_process'
import { existsSync, readFileSync, writeFileSync, accessSync, constants } from 'fs'
import https from 'https'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { createRequire } from 'module'
import chalk from 'chalk'
import { RANA_DIR } from './config.js'

const TOOLS = [
  { name: 'claude', pkg: '@anthropic-ai/claude-code' },
  { name: 'codex',  pkg: '@openai/codex' },
] as const

const RANA_PKG = 'rana-cli'

const CACHE_PATH  = join(RANA_DIR, 'update-check.json')
const CACHE_TTL   = 60 * 60 * 1000  // 1 hour

interface UpdateCache {
  checkedAt: number
  latestVersions: Record<string, string>
  ranaLatest?: string
  ranaCheckedAt?: number
}

function loadCache(): UpdateCache | null {
  try {
    if (!existsSync(CACHE_PATH)) return null
    return JSON.parse(readFileSync(CACHE_PATH, 'utf-8')) as UpdateCache
  } catch {
    return null
  }
}

function saveCache(cache: UpdateCache): void {
  try { writeFileSync(CACHE_PATH, JSON.stringify(cache)) } catch { /* non-fatal */ }
}

function getNpmGlobalRoot(): string | null {
  try {
    return execSync('npm root -g', {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return null
  }
}

function getInstalledVersion(globalRoot: string, pkg: string): string | null {
  try {
    const pkgJsonPath = join(globalRoot, pkg, 'package.json')
    if (!existsSync(pkgJsonPath)) return null
    const data = JSON.parse(readFileSync(pkgJsonPath, 'utf-8')) as { version?: string }
    return data.version ?? null
  } catch {
    return null
  }
}

function fetchLatestVersion(pkg: string): Promise<string | null> {
  return new Promise(resolve => {
    const url = `https://registry.npmjs.org/${encodeURIComponent(pkg)}/latest`
    const req = https.get(url, { timeout: 6000 }, res => {
      let body = ''
      res.on('data', (chunk: Buffer) => { body += chunk })
      res.on('end', () => {
        try {
          const data = JSON.parse(body) as { version?: string }
          resolve(data.version ?? null)
        } catch {
          resolve(null)
        }
      })
    })
    req.on('error', () => resolve(null))
    req.on('timeout', () => { req.destroy(); resolve(null) })
  })
}

function isNpmPrefixWritable(): boolean {
  try {
    const prefix = execSync('npm config get prefix', {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'ignore'],
    }).trim()
    const target = join(prefix, 'lib', 'node_modules')
    accessSync(existsSync(target) ? target : prefix, constants.W_OK)
    return true
  } catch {
    return false
  }
}

function runUpdate(pkg: string, version: string, useSudo: boolean): boolean {
  const cmd  = useSudo ? 'sudo' : 'npm'
  const args = useSudo
    ? ['npm', 'install', '-g', `${pkg}@${version}`]
    : ['install', '-g', `${pkg}@${version}`]

  const result = spawnSync(cmd, args, { stdio: 'inherit' })
  if (result.status !== 0 && !useSudo) {
    // Retry with sudo if it looks like a permissions failure
    const retry = spawnSync('sudo', ['npm', 'install', '-g', `${pkg}@${version}`], { stdio: 'inherit' })
    return retry.status === 0
  }
  return result.status === 0
}

export async function checkAndUpdateTools(): Promise<void> {
  const globalRoot = getNpmGlobalRoot()
  if (!globalRoot) return

  // Find which tools are actually installed
  const installed: Array<{ name: string; pkg: string; current: string }> = []
  for (const tool of TOOLS) {
    const version = getInstalledVersion(globalRoot, tool.pkg)
    if (version) installed.push({ ...tool, current: version })
  }
  if (!installed.length) return

  // Use cached latest versions if fresh enough
  const cache     = loadCache()
  const now       = Date.now()
  const cacheHit  = cache && (now - cache.checkedAt) < CACHE_TTL
  let latestVersions: Record<string, string> = cacheHit ? cache.latestVersions : {}

  if (!cacheHit) {
    const fetched = await Promise.all(
      installed.map(async t => ({ pkg: t.pkg, version: await fetchLatestVersion(t.pkg) }))
    )
    for (const { pkg, version } of fetched) {
      if (version) latestVersions[pkg] = version
    }
    saveCache({ checkedAt: now, latestVersions })
  }

  // Determine what needs updating
  const needsUpdate = installed.filter(
    t => latestVersions[t.pkg] && latestVersions[t.pkg] !== t.current
  )
  if (!needsUpdate.length) return

  const writable = isNpmPrefixWritable()

  process.stdout.write('\n')
  for (const tool of needsUpdate) {
    const latest = latestVersions[tool.pkg]
    process.stdout.write(
      chalk.dim('  updating ') +
      chalk.white(tool.name) +
      chalk.dim(`  ${tool.current} → `) +
      chalk.cyan(latest) + '\n'
    )

    const ok = runUpdate(tool.pkg, latest, !writable)
    if (ok) {
      process.stdout.write(chalk.green(`  ✔ ${tool.name} updated to ${latest}\n`))
      // Bust the cache so next run re-checks installed version
      saveCache({ checkedAt: 0, latestVersions })
    } else {
      process.stdout.write(chalk.yellow(`  ⚠ could not update ${tool.name}\n`))
    }
  }
  process.stdout.write('\n')

  // Check if rana itself has a newer version available
  await checkRanaSelfUpdate(cache)
}

async function checkRanaSelfUpdate(cache: UpdateCache | null): Promise<void> {
  try {
    const _require = createRequire(import.meta.url)
    const pkgPath  = join(dirname(fileURLToPath(import.meta.url)), '../../package.json')
    const pkg      = _require(pkgPath) as { version: string }
    const current  = pkg.version

    const now = Date.now()
    const cacheHit = cache?.ranaLatest && cache.ranaCheckedAt && (now - cache.ranaCheckedAt) < CACHE_TTL
    const latest = cacheHit
      ? cache!.ranaLatest!
      : await fetchLatestVersion(RANA_PKG)

    if (latest && !cacheHit) {
      const updated = loadCache() ?? { checkedAt: 0, latestVersions: {} }
      saveCache({ ...updated, ranaLatest: latest, ranaCheckedAt: now })
    }

    if (latest && latest !== current) {
      process.stdout.write(
        chalk.dim(`  rana ${current} → ${latest} available — `) +
        chalk.cyan(`npm install -g ${RANA_PKG}`) + '\n\n'
      )
    }
  } catch {
    // non-fatal: version check is best-effort
  }
}

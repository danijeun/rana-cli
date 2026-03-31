import { readFileSync, writeFileSync, readdirSync, existsSync } from 'fs'
import { join } from 'path'
import { CONFIG_PATH, ACCOUNTS_DIR } from './config.js'
import type { RanaConfig } from './config.js'
import type { Account } from './accounts.js'

export const CURRENT_CONFIG_VERSION  = 1
export const CURRENT_ACCOUNT_VERSION = 1

// ── Config migrations ─────────────────────────────────────────────────────────

type VersionedConfig = RanaConfig & { schemaVersion?: number }

/**
 * One entry per version step. Index 0 = v0→v1, index 1 = v1→v2, …
 * Each function receives the config at version N and returns it at version N+1.
 */
const configMigrations: Array<(cfg: VersionedConfig) => VersionedConfig> = [
  // v0 → v1: stamp baseline; no structural changes needed at this version
  (cfg) => ({ ...cfg, schemaVersion: 1 }),
]

function migrateConfig(): void {
  if (!existsSync(CONFIG_PATH)) return

  let cfg: VersionedConfig
  try {
    cfg = JSON.parse(readFileSync(CONFIG_PATH, 'utf-8')) as VersionedConfig
  } catch {
    return // corrupt — let loadConfig() surface the error normally
  }

  const from = cfg.schemaVersion ?? 0
  if (from >= CURRENT_CONFIG_VERSION) return

  let updated = cfg
  for (let v = from; v < CURRENT_CONFIG_VERSION; v++) {
    updated = configMigrations[v]!(updated)
  }

  writeFileSync(CONFIG_PATH, JSON.stringify(updated, null, 2))
}

// ── Account migrations ────────────────────────────────────────────────────────

type VersionedAccount = Account & { schemaVersion?: number }

/**
 * Same structure as configMigrations: index N upgrades vN → vN+1.
 */
const accountMigrations: Array<(acct: VersionedAccount) => VersionedAccount> = [
  // v0 → v1: stamp baseline; back-fill required fields that may be absent on
  //          accounts created before they were added to the schema.
  (acct) => ({
    ...acct,
    budgetUsd:     acct.budgetUsd  ?? 0,
    createdAt:     acct.createdAt  ?? new Date(0).toISOString(),
    schemaVersion: 1,
  }),
]

function migrateAccountFile(filePath: string): void {
  let acct: VersionedAccount
  try {
    acct = JSON.parse(readFileSync(filePath, 'utf-8')) as VersionedAccount
  } catch {
    return
  }

  const from = acct.schemaVersion ?? 0
  if (from >= CURRENT_ACCOUNT_VERSION) return

  let updated = acct
  for (let v = from; v < CURRENT_ACCOUNT_VERSION; v++) {
    updated = accountMigrations[v]!(updated)
  }

  writeFileSync(filePath, JSON.stringify(updated, null, 2))
}

function migrateAccounts(): void {
  if (!existsSync(ACCOUNTS_DIR)) return
  const files = readdirSync(ACCOUNTS_DIR).filter(f => f.endsWith('.json'))
  for (const f of files) {
    migrateAccountFile(join(ACCOUNTS_DIR, f))
  }
}

// ── Entry point ───────────────────────────────────────────────────────────────

/** Run all pending migrations. Safe to call on every launch — no-ops when up to date. */
export function runMigrations(): void {
  migrateConfig()
  migrateAccounts()
}

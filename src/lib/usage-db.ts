import { createRequire } from 'module'
import { DB_PATH, ensureRanaDir } from './config.js'

const require = createRequire(import.meta.url)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const Database = require('better-sqlite3') as any

export interface UsageRecord {
  accountName: string
  period: string         // YYYY-MM billing period
  tokensIn: number
  tokensOut: number
  costUsd: number
  recordedAt: string
}

export interface AccountUsage {
  period: string
  tokensIn: number
  tokensOut: number
  costUsd: number
  lastUpdated: string
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _db: any = null

function db() {
  if (!_db) {
    ensureRanaDir()
    _db = new Database(DB_PATH)
    _db.exec(`
      CREATE TABLE IF NOT EXISTS usage_records (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        account_name TEXT    NOT NULL,
        period       TEXT    NOT NULL,
        tokens_in    INTEGER DEFAULT 0,
        tokens_out   INTEGER DEFAULT 0,
        cost_usd     REAL    DEFAULT 0,
        recorded_at  TEXT    NOT NULL,
        UNIQUE(account_name, period)
      );
      CREATE INDEX IF NOT EXISTS idx_usage_account ON usage_records(account_name, period);
    `)
  }
  return _db
}

export function upsertUsage(record: UsageRecord): void {
  db().prepare(`
    INSERT INTO usage_records (account_name, period, tokens_in, tokens_out, cost_usd, recorded_at)
    VALUES (@accountName, @period, @tokensIn, @tokensOut, @costUsd, @recordedAt)
    ON CONFLICT(account_name, period) DO UPDATE SET
      tokens_in   = excluded.tokens_in,
      tokens_out  = excluded.tokens_out,
      cost_usd    = excluded.cost_usd,
      recorded_at = excluded.recorded_at
  `).run(record)
}

export function getUsage(accountName: string, period?: string): AccountUsage | null {
  const p = period ?? currentPeriod()
  const row = db().prepare(`
    SELECT period, tokens_in, tokens_out, cost_usd, recorded_at
    FROM usage_records WHERE account_name = ? AND period = ?
  `).get(accountName, p)
  if (!row) return null
  return {
    period:      row.period,
    tokensIn:    row.tokens_in,
    tokensOut:   row.tokens_out,
    costUsd:     row.cost_usd,
    lastUpdated: row.recorded_at,
  }
}

export function getAllUsage(): Record<string, AccountUsage> {
  const p = currentPeriod()
  const rows = db().prepare(`
    SELECT account_name, period, tokens_in, tokens_out, cost_usd, recorded_at
    FROM usage_records WHERE period = ?
  `).all(p)
  const out: Record<string, AccountUsage> = {}
  for (const row of rows) {
    out[row.account_name] = {
      period:      row.period,
      tokensIn:    row.tokens_in,
      tokensOut:   row.tokens_out,
      costUsd:     row.cost_usd,
      lastUpdated: row.recorded_at,
    }
  }
  return out
}

export function currentPeriod(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export function closeDb(): void {
  if (_db) { _db.close(); _db = null }
}

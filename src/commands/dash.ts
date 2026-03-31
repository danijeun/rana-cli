import { Command } from 'commander'
import chalk from 'chalk'
import ora from 'ora'
import { createWriteStream } from 'fs'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { join } from 'path'
import { spawn } from 'child_process'
import { printBannerOnce } from '../lib/banner.js'
import { getAllUsage, currentPeriod } from '../lib/usage-db.js'
import { listAccounts } from '../lib/accounts.js'
import { LOGS_DIR, DASH_PID_FILE } from '../lib/config.js'

const accent  = chalk.hex('#CC785C')
const dim     = chalk.hex('#777777')
const success = chalk.hex('#7EC8A4')
const info    = chalk.hex('#7AB8F5')

const DEFAULT_PORT = 4242

function isDashRunning(): boolean {
  if (!existsSync(DASH_PID_FILE)) return false
  try {
    const pid = parseInt(readFileSync(DASH_PID_FILE, 'utf-8').trim(), 10)
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function startDashDaemon(port: number): void {
  const child = spawn(process.execPath, [process.argv[1], '--dash-server', '--port', String(port)], {
    detached: true,
    stdio:    'ignore',
    env:      { ...process.env },
  })
  child.unref()
  writeFileSync(DASH_PID_FILE, String(child.pid))
}

function stopDashDaemon(): boolean {
  if (!existsSync(DASH_PID_FILE)) return false
  try {
    const pid = parseInt(readFileSync(DASH_PID_FILE, 'utf-8').trim(), 10)
    process.kill(pid, 'SIGTERM')
    return true
  } catch {
    return false
  }
}

export function registerDash(program: Command): void {
  const dash = program
    .command('dash')
    .description('Manage the background web dashboard')

  // Default: `rana dash` → start (or reopen) dashboard
  dash
    .option('-p, --port <port>', 'Port to listen on', String(DEFAULT_PORT))
    .option('--export', 'Export usage to CSV and exit')
    .option('--stop', 'Stop the running dashboard server')
    .action(async (opts: { port: string; export?: boolean; stop?: boolean }) => {
      printBannerOnce()

      if (opts.export) {
        await exportCsv()
        return
      }

      if (opts.stop) {
        const stopped = stopDashDaemon()
        console.log(stopped ? success('Dashboard stopped.') : dim('Dashboard was not running.'))
        return
      }

      const port = parseInt(opts.port, 10)

      if (isDashRunning()) {
        console.log(info(`Dashboard already running → `) + accent(`http://localhost:${port}`))
        await openBrowser(port)
        return
      }

      const spinner = ora('Starting dashboard…').start()
      startDashDaemon(port)

      // Give the server ~1s to bind before opening browser
      await new Promise(r => setTimeout(r, 1000))
      spinner.succeed(accent('Dashboard running  ') + dim('(background)') + `\n  → http://localhost:${port}`)

      await openBrowser(port)
      // Return prompt immediately — daemon keeps running
    })
}

async function openBrowser(port: number): Promise<void> {
  try {
    const { default: open } = await import('open')
    await open(`http://localhost:${port}`)
  } catch { /* non-fatal */ }
}

async function exportCsv(): Promise<void> {
  const spinner  = ora('Exporting usage…').start()
  const usage    = getAllUsage()
  const accounts = listAccounts()
  const period   = currentPeriod()
  const outPath  = join(LOGS_DIR, `usage-${period}.csv`)

  const rows = ['account,tool,period,tokens_in,tokens_out,cost_usd,budget_usd']
  for (const acct of accounts) {
    const u = usage[acct.name]
    rows.push([
      acct.name, acct.tool, period,
      u?.tokensIn ?? 0, u?.tokensOut ?? 0,
      u?.costUsd  ?? 0,
    ].join(','))
  }

  const ws = createWriteStream(outPath)
  ws.write(rows.join('\n'))
  ws.end()
  spinner.succeed(success(`Exported to ${outPath}`))
}

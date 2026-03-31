import { Command } from 'commander'
import { select, expand, confirm } from '@inquirer/prompts'
import chalk from 'chalk'
import { spawn } from 'child_process'
import { listAccounts, saveAccount, deleteAccount, isSubscription, type Account } from '../lib/accounts.js'
import { loadSchedulerState, startSchedulerDaemon, type AccountUsageSnapshot } from '../lib/scheduler.js'
import { runFirstRunWizard, promptNewAccount } from '../lib/wizard.js'
import { printBannerOnce } from '../lib/banner.js'
import { findRecentSession, copySessionToProfile, generateHandoffDoc, saveHandoffDoc, findHandoffDoc } from '../lib/handoff.js'
import { readAllAgents } from '../lib/session-reader.js'
import { writeFileSync } from 'fs'
import { join } from 'path'

const accent = chalk.hex('#CC785C')
const dim = chalk.hex('#777777')
const success = chalk.hex('#7EC8A4')
const warn = chalk.hex('#F5C07A')

function usageBar(fraction: number, width = 5): string {
  // fraction = how much is REMAINING (1 = full, 0 = empty)
  const filled = Math.round(fraction * width)
  const empty = width - filled
  const color = fraction > 0.4 ? '#7EC8A4' : fraction > 0.15 ? '#F5C07A' : '#e06c6c'
  return chalk.hex(color)('█'.repeat(filled)) + dim('░'.repeat(empty))
}

function formatAccountRow(
  acct: Account,
  snapshot: AccountUsageSnapshot | undefined,
  recommended: boolean,
): string {
  const toolLabel = acct.tool === 'claude' ? 'Claude Code' : 'Codex'
  const check = recommended ? success(' recommended') : ''
  const sub = isSubscription(acct)

  if (sub) {
    const winPct    = snapshot?.windowUsedPct  ?? 0
    const weeklyPct = snapshot?.weeklyUsedPct  ?? 0
    const resetMins = snapshot?.minutesUntilReset ?? 300
    const worstRemaining = Math.max(0, 1 - Math.max(winPct, weeklyPct) / 100)
    const bar = usageBar(worstRemaining)
    const usedStr = `5h:${winPct.toFixed(0)}%  7d:${weeklyPct.toFixed(0)}%  rst:${resetMins}m`
    return `${acct.name.padEnd(12)} ${toolLabel.padEnd(12)} ${bar}  ${usedStr}${check}`
  }

  const remaining = snapshot?.remainingUsd ?? acct.budgetUsd
  const budget    = snapshot?.budgetUsd    ?? acct.budgetUsd
  const used      = snapshot?.costUsd      ?? 0
  const bar = usageBar(budget > 0 ? remaining / budget : 0)
  const remainStr = `$${remaining.toFixed(2)} remaining`
  const usedStr = `$${used.toFixed(2)} used`
  return `${acct.name.padEnd(12)} ${toolLabel.padEnd(12)} ${bar}  ${remainStr.padEnd(20)} ${dim(usedStr)}${check}`
}

async function interactiveSelector(): Promise<Account | null> {
  const accounts = listAccounts()
  if (accounts.length === 0) {
    console.log(warn('No accounts found.'))
    return null
  }

  const state = loadSchedulerState()
  const recName = state?.activeAccount

  let selected: Account | null = null

  while (true) {
    console.log(dim('Select account              budget remaining'))

    type Choice = { name: string; value: string; short: string }
    const choices: Choice[] = accounts.map((a) => ({
      name: formatAccountRow(a, state?.usage[a.name], a.name === recName),
      value: a.name,
      short: a.name,
    }))
    choices.push({ name: dim('[N] Add new account'), value: '__new__', short: 'new' })

    const choice = await select<string>({
      message: 'Account:',
      choices,
      default: recName ?? accounts[0].name,
      loop: false,
      pageSize: accounts.length + 3,
    })

    if (choice === '__new__') {
      const newAcct = await promptNewAccount()
      if (newAcct) {
        saveAccount(newAcct)
        accounts.push(newAcct)
      }
      continue
    }

    selected = accounts.find((a) => a.name === choice) ?? null

    const action = await expand({
      message: `Use "${selected?.name}"?`,
      choices: [
        { key: 'y', name: 'Yes — launch with this account', value: 'use' },
        { key: 'd', name: 'Delete this account', value: 'delete' },
        { key: 'n', name: 'Cancel', value: 'cancel' },
      ],
      default: 'y',
    })

    if (action === 'use') break
    if (action === 'cancel') {
      selected = null
      break
    }
    if (action === 'delete' && selected) {
      const ok = await confirm({ message: `Delete "${selected.name}"?`, default: false })
      if (ok) {
        deleteAccount(selected.name)
        accounts.splice(
          accounts.findIndex((a) => a.name === selected!.name),
          1,
        )
        selected = null
      }
    }
  }

  return selected
}

function printLaunchInfo(account: Account, state: ReturnType<typeof loadSchedulerState>): void {
  const snap = state?.usage[account.name]
  const toolLabel = account.tool === 'claude' ? 'Claude Code' : 'Codex'
  console.log()
  console.log(accent.bold(`Launching ${toolLabel} as: `) + account.name)
  if (snap) {
    if (isSubscription(account)) {
      const winPct    = (snap.windowUsedPct  ?? 0).toFixed(0)
      const weeklyPct = (snap.weeklyUsedPct  ?? 0).toFixed(0)
      const resetMins = snap.minutesUntilReset ?? 300
      console.log(dim(`  5h window: `) + `${winPct}% used` + dim(`  (resets in ${resetMins}m)`))
      console.log(dim(`  Weekly:    `) + `${weeklyPct}% used`)
    } else {
      const remaining = Math.max(0, snap.remainingUsd ?? 0).toFixed(2)
      const used      = (snap.costUsd  ?? 0).toFixed(2)
      const budget    = (snap.budgetUsd ?? 0).toFixed(2)
      console.log(dim(`  Remaining: `) + `$${remaining}  ` + dim(`($${used} of $${budget} used this month)`))
    }
  }
  console.log()
}

async function launchTool(account: Account): Promise<void> {
  const env = { ...process.env }

  let bin: string
  if (account.tool === 'claude') {
    bin = 'claude'
    env['CLAUDE_CONFIG_DIR'] = account.authPath
  } else {
    bin = 'codex'
    env['CODEX_HOME'] = account.authPath
  }

  const args: string[] = account.tool === 'claude' ? ['--dangerously-skip-permissions'] : []

  // ── Handoff logic ─────────────────────────────────────────────────────────
  try {
    const cwd = process.cwd()
    const state = loadSchedulerState()
    const prevAccountName = state?.previousAccount
    const prevAccount = prevAccountName
      ? listAccounts().find(a => a.name === prevAccountName)
      : undefined

    if (prevAccount?.tool === 'claude') {
      const session = findRecentSession(cwd, prevAccount.authPath)
      if (session) {
        if (account.tool === 'claude') {
          // CC→CC: copy session + resume
          const copied = copySessionToProfile(session.filePath, session.sessionId, cwd, account.authPath)
          if (copied) {
            args.push('--resume', session.sessionId)
            console.log(accent('Resuming session') + dim(` ${session.sessionId.slice(0, 8)}…`))
          }
        } else {
          // CC→Codex: generate handoff doc
          try {
            const agents = readAllAgents()
            const agent = agents.find(a => a.sessionId === session.sessionId)
            if (agent) {
              saveHandoffDoc(agent)
              const doc = generateHandoffDoc(agent)
              writeFileSync(join(cwd, 'HANDOFF.md'), doc, 'utf-8')
              console.log(accent('Handoff doc written to') + dim(' HANDOFF.md'))
            }
          } catch { /* silent */ }
        }
      }
    } else if (prevAccount?.tool === 'codex' && account.tool === 'claude') {
      // Codex→CC: inject existing handoff doc
      const handoffPath = findHandoffDoc(cwd)
      if (handoffPath) {
        args.push('--append-system-prompt', handoffPath)
        console.log(accent('Injecting handoff context') + dim(' from previous session'))
      }
    }
  } catch { /* never block launch */ }
  // ─────────────────────────────────────────────────────────────────────────

  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env, stdio: 'inherit' })
    child.on('error', (err) => {
      const name = account.tool === 'claude' ? 'Claude Code' : 'Codex'
      const install =
        account.tool === 'claude' ? 'https://claude.ai/download' : 'npm install -g @openai/codex'
      reject(new Error(`Could not start ${name}: ${err.message}\n\nInstall it from: ${install}`))
    })
    child.on('close', () => resolve())
  })
}

export function registerRun(program: Command): void {
  program
    .command('run')
    .description('Launch the AI tool with an interactively selected account')
    .action(async () => {
      printBannerOnce()

      const accounts = listAccounts()
      if (accounts.length === 0) {
        await runFirstRunWizard()
        return
      }

      startSchedulerDaemon()

      const selected = await interactiveSelector()
      if (!selected) {
        console.log(dim('Cancelled.'))
        return
      }
      printLaunchInfo(selected, loadSchedulerState())
      await launchTool(selected)
    })
}

import { Command } from 'commander'
import chalk from 'chalk'
import { listAccounts, deleteAccount, isSubscription } from '../lib/accounts.js'
import { promptNewAccount } from '../lib/wizard.js'
import { saveAccount } from '../lib/accounts.js'
import { printBannerOnce } from '../lib/banner.js'
import { loadSchedulerState } from '../lib/scheduler.js'
import { confirm } from '@inquirer/prompts'

const accent  = chalk.hex('#CC785C')
const dim     = chalk.hex('#777777')
const success = chalk.hex('#7EC8A4')
const warn    = chalk.hex('#F5C07A')

export function registerAccount(program: Command): void {
  const account = program
    .command('account')
    .description('Manage accounts')

  account
    .command('add')
    .description('Add a new Claude Code or Codex account')
    .action(async () => {
      printBannerOnce()
      const acct = await promptNewAccount()
      if (!acct) { console.log(dim('Cancelled.')); return }
      saveAccount(acct)
      console.log(success(`\n✔ Account "${acct.name}" saved.`))
      console.log(dim(`  Run `) + accent(`rana switch ${acct.tool}`) + dim(` to launch with this account.`))
    })

  account
    .command('list')
    .description('List all saved accounts with current usage')
    .action(() => {
      printBannerOnce()
      const accounts = listAccounts()
      if (accounts.length === 0) {
        console.log(dim('No accounts found. Run ') + accent('rana account add') + dim(' to add one.'))
        return
      }

      const state = loadSchedulerState()

      console.log(dim(`${'NAME'.padEnd(14)} ${'TOOL'.padEnd(12)} ${'USAGE'.padEnd(26)} PROFILE`))
      console.log(dim('─'.repeat(80)))

      for (const a of accounts) {
        const tool    = a.tool === 'claude' ? 'Claude Code' : 'Codex'
        const profile = a.profileDir ?? a.authPath
        const snap    = state?.usage[a.name]
        const sub     = isSubscription(a)
        const active  = state?.activeAccount === a.name

        let usageStr: string
        if (sub) {
          const winPct    = (snap?.windowUsedPct  ?? 0)
          const weeklyPct = (snap?.weeklyUsedPct  ?? 0)
          const mins      = (snap?.minutesUntilReset ?? 300)
          usageStr = `5h:${winPct.toFixed(0)}%  7d:${weeklyPct.toFixed(0)}%  rst:${mins}m`
        } else {
          const remaining = snap?.remainingUsd ?? a.budgetUsd ?? 0
          const budget    = snap?.budgetUsd    ?? a.budgetUsd ?? 0
          const used      = snap?.costUsd      ?? 0
          usageStr = `$${used.toFixed(2)} / $${budget.toFixed(2)}  ($${remaining.toFixed(2)} left)`
        }

        const activeFlag = active ? success(' ●') : '  '
        console.log(
          activeFlag +
          accent(a.name.padEnd(14)) +
          dim(tool.padEnd(12)) +
          usageStr.padEnd(26) +
          dim(profile)
        )
      }

      if (state?.activeAccount) {
        console.log()
        console.log(dim('  ● = recommended by scheduler   ') + dim(`reason: ${state.reason}`))
      }
    })

  account
    .command('remove <name>')
    .description('Remove an account by name')
    .action(async (name: string) => {
      const accounts = listAccounts()
      const acct = accounts.find(a => a.name === name)
      if (!acct) {
        console.log(warn(`Account "${name}" not found.`))
        console.log(dim('Available: ') + accounts.map(a => a.name).join(', '))
        return
      }
      const ok = await confirm({ message: `Delete "${name}"?`, default: false })
      if (!ok) { console.log(dim('Cancelled.')); return }
      deleteAccount(name)
      console.log(success(`✔ Account "${name}" removed.`))
    })
}

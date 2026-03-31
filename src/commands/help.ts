import { Command } from 'commander'
import chalk from 'chalk'
import { printBannerOnce } from '../lib/banner.js'

const accent  = chalk.hex('#CC785C')
const dim     = chalk.hex('#777777')
const info    = chalk.hex('#7AB8F5')
const success = chalk.hex('#7EC8A4')

const COMMANDS = {
  run: {
    summary: 'Launch AI tool using the account with most remaining budget',
    detail: `
  ${accent('rana run')}
    Picks the account with the most remaining monthly budget across
    all configured tools (Claude Code and Codex) and launches it.
    Triggers first-run wizard if no accounts exist.

  ${accent('rana run --force')}
    Opens interactive account selector. Use ↑↓ to navigate,
    N to add a new account, D to delete the selected one.
`,
  },
  agent: {
    summary: 'Inspect and monitor Claude Code agents',
    detail: `
  ${accent('rana agent list')}
    Tree view of all agents parsed from Claude Code session files.
    Shows role, type, status, model, runtime, and token count.

  ${accent('rana agent tasks')}
    Shared task board across all agent sessions.
    Columns: task description, assignee, status, last updated.

  ${accent('rana agent log <role>')}
    Live-tails the summarized log for an agent.
    ${dim('--last <n>')}  Print N most recent entries and exit.
    ${dim('--raw')}       Skip summarization, show raw tool calls.

  ${accent('rana agent status <role>')}
    Full detail card: model, tokens in/out, cost, current task,
    last action, received messages.

  ${accent('rana agent watch')}
    Compact live team view. Refreshes every 2 seconds.
    Shows all agents + current action + team-level cost.
    Designed for a side terminal pane.
`,
  },
  dash: {
    summary: 'Web dashboard at localhost:4242',
    detail: `
  ${accent('rana dash')}
    Starts Express server and opens browser at localhost:4242.
    Four panels: agent tree, task board, log feed, usage strip.
    Updates via WebSocket — no page refresh needed.

  ${accent('rana dash --port <n>')}
    Use a custom port (default: 4242).

  ${accent('rana dash --export')}
    Dump current billing period usage to CSV and exit.
    Output: ~/.rana/logs/usage-YYYY-MM.csv
`,
  },
}

function printMainHelp(): void {
  printBannerOnce()
  console.log(accent.bold('rana') + dim(' — AI Engineering CLI\n'))
  console.log(dim('Usage: ') + 'rana <command> [options]\n')
  console.log(dim('Commands:\n'))

  for (const [cmd, { summary }] of Object.entries(COMMANDS)) {
    console.log(`  ${accent(cmd.padEnd(12))} ${summary}`)
  }

  console.log()
  console.log(dim('Run ') + info('rana help <command>') + dim(' for detailed help on any command.'))
  console.log()
}

function printCommandHelp(cmd: string): void {
  const entry = COMMANDS[cmd as keyof typeof COMMANDS]
  if (!entry) {
    console.log(chalk.hex('#F5C07A')(`Unknown command: ${cmd}`))
    console.log(dim('Available: ') + Object.keys(COMMANDS).join(', '))
    return
  }
  console.log()
  console.log(accent.bold(`rana ${cmd}`) + dim(` — ${entry.summary}\n`))
  console.log(entry.detail)
}

export function registerHelp(program: Command): void {
  program
    .command('help [command]')
    .description('Show help for rana or a specific command')
    .action((cmd?: string) => {
      if (cmd) {
        printCommandHelp(cmd)
      } else {
        printMainHelp()
      }
    })
}

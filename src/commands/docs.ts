import { Command } from 'commander'
import chalk from 'chalk'
import { printBannerOnce } from '../lib/banner.js'

const accent  = chalk.hex('#CC785C')
const dim     = chalk.hex('#777777')
const info    = chalk.hex('#7AB8F5')
const success = chalk.hex('#7EC8A4')
const warn    = chalk.hex('#F5C07A')

const h1 = (s: string) => '\n' + accent.bold(s) + '\n' + dim('─'.repeat(s.length))
const h2 = (s: string) => '\n' + info(s)
const cmd = (s: string) => accent(s)
const flag = (s: string) => dim(s)
const note = (s: string) => dim('  ' + s)

const DOCS = `
${h1('rana  —  AI Engineering CLI')}

${note('Manage Claude Code and Codex accounts, monitor agents, and track usage.')}
${note('All data is read locally from ~/.claude — no API calls required.')}

${h1('INSTALLATION')}

  npm install -g rana-cli          Install globally
  rana switch claude               First run triggers account setup wizard

${h1('COMMANDS')}

${h2('rana switch claude')}

  Auto-selects the Claude Code account with the most monthly budget
  headroom, then launches ${cmd('claude --dangerously-skip-permissions')}.

  First run triggers the setup wizard if no accounts exist.

  ${flag('--force')}   Open the interactive account selector instead of auto-picking.

  ${dim('Selector UI:')}
    ❯ personal   Claude Code   ███░░  31%  $15/$50   ✔ recommended
      work        Claude Code   ████░  84%  $84/$100
      client-a    Codex         █░░░░   8%  $16/$200

    ${flag('↑↓')} navigate  ${flag('Enter')} select  ${flag('N')} add new  ${flag('D')} delete  ${flag('Esc')} cancel

${h2('rana switch codex')}

  Same as above but filters to Codex accounts only.
  ${flag('--force')} opens the interactive selector.

${h2('rana agent list')}

  Tree view of all active agents parsed from Claude Code session files.

    role           type           status       model          runtime  tokens
    ─────────────────────────────────────────────────────────────────────────
    lead           orchestrator   ${success('● active')}     claude-sonnet  1h12m    94k
    └── backend    teammate       ${success('● active')}     claude-sonnet  48m      31k
    └── frontend   teammate       ${dim('✔ done')}       claude-sonnet  22m      14k

${h2('rana agent tasks')}

  Shared task board across all sessions.
  Columns: task description, assignee, status, last updated.

${h2('rana agent log <role>')}

  Live-tails the summarized log for the named agent.

    [14:22:09]  ${accent('WRITE')}    Implemented JWT validation middleware
                ${dim('why:')}     Missing expiry check caused silent auth bypass
    [14:22:19]  ${success('MESSAGE')}  Notified frontend — token interface ready
    [14:22:31]  ${info('READ')}     Inspected login route before refactoring
    [14:22:44]  ${warn('BLOCKED')}  Waiting on frontend to confirm token shape

  ${flag('--last <n>')}   Print N most recent entries then exit.
  ${flag('--raw')}        Skip summarization, show raw tool call data.

${h2('rana agent status <role>')}

  Full detail card: model, tokens in/out, cost, current task, last action.

${h2('rana agent watch')}

  Compact live team view — refreshes every 2 seconds.
  Shows all agents + current action + team-level token cost.
  Designed to run in a narrow side pane.

${h2('rana dash')}

  Starts the web dashboard as a background daemon and opens the browser.

    ${accent('http://localhost:4242')}         Main dashboard (4 panels)
    ${accent('http://localhost:4242/changelog')}  Release history blog

  Four panels update live via WebSocket:
    1. Agent Tree   — status, model, runtime per agent
    2. Task Board   — Pending / Running / Done kanban
    3. Log Feed     — summarized log for selected agent
    4. Agent Detail — tokens, cost, task list

  Usage strip (always visible at bottom):
    Monthly budget bar + 5-hour window cost + minutes until window reset

  ${flag('--port <n>')}   Use a custom port (default: 4242).
  ${flag('--stop')}       Kill the background dashboard server.
  ${flag('--export')}     Dump usage to CSV (~/.rana/logs/usage-YYYY-MM.csv) and exit.

${h2('rana docs')}

  Show this reference. Add ${flag('--web')} to open the docs in the dashboard instead.

${h2('rana help [command]')}

  Short help screen. ${flag('rana help <command>')} for switch, agent, or dash.

${h1('ACCOUNT SETUP')}

  Accounts are stored at ${dim('~/.rana/accounts/<name>.json')} (chmod 600).
  Credentials live in isolated profile dirs at ${dim('~/.rana/profiles/<name>/')}.

  When adding a Claude Code account, rana creates the profile dir and shows
  you exactly which command to run in another terminal:

    ${dim('CLAUDE_CONFIG_DIR=~/.rana/profiles/work \\')}
    ${dim('  claude auth login --claudeai')}

  After you complete the browser flow and press Enter, rana validates
  that ${dim('.credentials.json')} was written before saving the account.

  ${dim('Login types:')}  Claude.ai subscription  ·  Anthropic Console  ·  SSO
                 Use existing config directory (manual path)

${h1('SCHEDULER')}

  A background daemon starts automatically on first use.
  Every 5 minutes it reads each account's JSONL files, computes
  monthly spend, and ranks accounts by remaining budget headroom.

  State is written to ${dim('~/.rana/scheduler-state.json')}.
  ${cmd('rana switch claude')} reads this file to pick the best account instantly.

${h1('USAGE TRACKING')}

  rana reads ${dim('~/.claude/projects/**/*.jsonl')} directly — no API calls.
  This is the same approach as ${dim('ccusage')} and works fully offline.

  ${dim('5-hour billing window')}
    Claude Code rate limits reset on a 5-hour rolling window.
    rana tracks this window so you know how much headroom you have
    right now, not just for the month.

  ${dim('Pricing (per million tokens):')}
    Opus 4     in $15.00  out $75.00  cache-write $18.75  cache-read $1.50
    Sonnet 4   in  $3.00  out $15.00  cache-write  $3.75  cache-read $0.30
    Haiku 4    in  $0.80  out  $4.00  cache-write  $1.00  cache-read $0.08

${h1('RUNTIME FILES')}

  ${dim('~/.rana/')}
    ${dim('accounts/')}          One JSON per account (chmod 600)
    ${dim('profiles/')}          Isolated Claude/Codex config dirs per account
    ${dim('usage.db')}           SQLite token/cost history
    ${dim('scheduler-state.json')}  Active account recommendation
    ${dim('scheduler.pid')}      Scheduler daemon PID
    ${dim('dash.pid')}           Dashboard daemon PID
    ${dim('logs/')}              Summary cache + CSV exports

${h1('TROUBLESHOOTING')}

  ${warn('claude: command not found')}
    Install Claude Code: https://claude.ai/download

  ${warn('No agents showing in rana agent list')}
    rana reads ~/.claude/projects/**/*.jsonl — start a Claude Code session first.
    Sessions with only internal bookkeeping events are filtered automatically.

  ${warn('Dashboard port already in use')}
    ${cmd('rana dash --stop')} then ${cmd('rana dash --port 4243')}

  ${warn('Scheduler not updating')}
    kill $(cat ~/.rana/scheduler.pid) then run any rana command to restart it.

  ${warn('Credentials expired / login broken')}
    Delete the account and re-add it: ${cmd('rana switch claude --force')} → D → N
`

export function registerDocs(program: Command): void {
  program
    .command('docs')
    .description('Full in-terminal reference for all rana commands')
    .option('--web', 'Open docs in the dashboard browser instead')
    .action(async (opts: { web?: boolean }) => {
      printBannerOnce()

      if (opts.web) {
        const port = 4242
        console.log(info(`Opening docs at http://localhost:${port}/changelog`))
        try {
          const { default: open } = await import('open')
          await open(`http://localhost:${port}/changelog`)
        } catch {
          console.log(dim('Could not open browser. Run rana dash first.'))
        }
        return
      }

      console.log(DOCS)
    })
}

import { Command } from 'commander'
import chalk from 'chalk'
import { readAllAgents, watchSessions, type AgentInfo, type AgentTask } from '../lib/session-reader.js'
import { summarizeToolCalls, type LogEntry, type LogLabel } from '../lib/summarizer.js'
import { printBannerOnce } from '../lib/banner.js'

const accent  = chalk.hex('#CC785C')
const dim     = chalk.hex('#777777')
const success = chalk.hex('#7EC8A4')
const warn    = chalk.hex('#F5C07A')
const info    = chalk.hex('#7AB8F5')

type ChalkFn = (text: string) => string

function labelColor(label: LogLabel): ChalkFn {
  switch (label) {
    case 'READ':    return info
    case 'WRITE':   return accent
    case 'MESSAGE': return success
    case 'BLOCKED': return warn
  }
}

function statusDot(status: AgentInfo['status']): string {
  switch (status) {
    case 'active':  return success('●')
    case 'done':    return dim('✔')
    case 'blocked': return warn('⚠')
    case 'idle':    return dim('○')
  }
}

function fmtDuration(isoStart: string): string {
  const ms = Date.now() - new Date(isoStart).getTime()
  const s  = Math.floor(ms / 1000)
  if (s < 60)    return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60)    return `${m}m`
  const h = Math.floor(m / 60)
  return `${h}h${m % 60}m`
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000)     return `${(n / 1_000).toFixed(0)}k`
  return String(n)
}

function fmtTimestamp(iso: string): string {
  const d = new Date(iso)
  return `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:${String(d.getSeconds()).padStart(2,'0')}`
}

function printAgentTree(agents: AgentInfo[]): void {
  if (agents.length === 0) {
    console.log(dim('No active agent sessions found in ~/.claude/projects/'))
    return
  }

  const orch = agents.filter(a => a.type === 'orchestrator')
  const team = agents.filter(a => a.type === 'teammate')

  const header = [
    'role'.padEnd(14),
    'type'.padEnd(14),
    'status'.padEnd(12),
    'model'.padEnd(14),
    'runtime'.padEnd(8),
    'tokens',
  ].join('')
  console.log(dim(header))
  console.log(dim('─'.repeat(76)))

  const printRow = (a: AgentInfo, prefix = '') => {
    const total = fmtTokens(a.tokensIn + a.tokensOut)
    const cols = [
      (prefix + a.role).padEnd(14),
      a.type.padEnd(14),
      `${statusDot(a.status)} ${a.status}`.padEnd(12),
      a.model.padEnd(14),
      fmtDuration(a.startedAt).padEnd(8),
      `${total} tokens`,
    ]
    console.log(cols.join(''))
  }

  for (const o of orch) {
    printRow(o)
    const children = team.filter(t => t.projectPath === o.projectPath)
    for (let i = 0; i < children.length; i++) {
      const isLast = i === children.length - 1
      printRow(children[i], isLast ? '└── ' : '├── ')
    }
  }

  // Orphan teammates (no matching orchestrator)
  const orchPaths = new Set(orch.map(o => o.projectPath))
  for (const t of team.filter(t => !orchPaths.has(t.projectPath))) {
    printRow(t)
  }
}

function printTaskBoard(agents: AgentInfo[]): void {
  const allTasks: AgentTask[] = agents.flatMap(a => a.tasks)
  if (allTasks.length === 0) {
    console.log(dim('No tasks found in session files.'))
    return
  }

  const cols = [
    'TASK'.padEnd(28),
    'ASSIGNED'.padEnd(14),
    'STATUS'.padEnd(10),
    'UPDATED',
  ]
  console.log(dim(cols.join('')))
  console.log(dim('─'.repeat(70)))

  for (const t of allTasks) {
    const statusStr = t.status === 'running' ? success('● running') :
                      t.status === 'done'    ? dim('✔ done')    :
                                               warn('○ pending')
    const ago = fmtDuration(t.updatedAt) + ' ago'
    console.log([
      t.description.slice(0, 26).padEnd(28),
      t.assignedTo.padEnd(14),
      statusStr.padEnd(10 + 9),   // +9 for chalk escapes
      dim(ago),
    ].join(''))
  }
}

async function printLog(
  role: string,
  agents: AgentInfo[],
  opts: { last?: number; raw?: boolean }
): Promise<void> {
  const agent = agents.find(a => a.role === role)
  if (!agent) {
    console.log(warn(`No agent with role "${role}" found.`))
    console.log(dim('Available roles: ') + agents.map(a => a.role).join(', '))
    return
  }

  let calls = agent.toolCalls
  if (opts.last) calls = calls.slice(-opts.last)

  const entries = await summarizeToolCalls(calls, { raw: opts.raw })

  for (const e of entries) {
    const ts    = dim(`[${fmtTimestamp(e.timestamp)}]`)
    const label = labelColor(e.label)(e.label.padEnd(8))
    console.log(`${ts}  ${label} ${e.action}`)
    if (e.why) {
      console.log(`${''.padEnd(12)}  ${dim('why:')}     ${dim(e.why)}`)
    }
  }
}

async function printStatus(role: string, agents: AgentInfo[]): Promise<void> {
  const agent = agents.find(a => a.role === role)
  if (!agent) {
    console.log(warn(`No agent with role "${role}" found.`))
    return
  }

  const line = (label: string, value: string) =>
    console.log(`  ${dim(label.padEnd(18))} ${value}`)

  console.log()
  console.log(accent.bold(`Agent: ${agent.role}`))
  console.log(dim('─'.repeat(40)))
  line('Type:',      agent.type)
  line('Model:',     agent.model)
  line('Status:',    `${statusDot(agent.status)} ${agent.status}`)
  line('Runtime:',   fmtDuration(agent.startedAt))
  line('Tokens in:', fmtTokens(agent.tokensIn))
  line('Tokens out:', fmtTokens(agent.tokensOut))
  line('Cost:',       `$${agent.costUsd.toFixed(4)}`)
  if (agent.currentTask) line('Current task:', agent.currentTask)
  if (agent.lastAction)  line('Last action:', agent.lastAction)
  if (agent.tasks.length > 0) {
    console.log()
    console.log(dim('  Tasks:'))
    for (const t of agent.tasks) {
      const s = t.status === 'done' ? success('✔') : t.status === 'running' ? accent('●') : dim('○')
      console.log(`    ${s} ${t.description} ${dim(`(${t.status})`)}`)
    }
  }
  console.log()
}

function printWatch(agents: AgentInfo[]): void {
  process.stdout.write('\x1b[2J\x1b[H')  // clear screen
  console.log(accent.bold('rana agent watch') + dim('  (refreshes every 2s, Ctrl+C to exit)'))
  console.log()

  const totalCost = agents.reduce((s, a) => s + a.costUsd, 0)
  console.log(dim('Team cost this session: ') + accent(`$${totalCost.toFixed(4)}`))
  console.log()
  printAgentTree(agents)
  console.log()
  console.log(dim('─'.repeat(40)))

  for (const a of agents) {
    if (a.lastAction) {
      console.log(dim(`  ${a.role.padEnd(12)}`), info(a.lastAction.slice(0, 60)))
    }
  }
}

export function registerAgent(program: Command): void {
  const agent = program
    .command('agent')
    .description('Inspect and monitor Claude Code agents')

  agent
    .command('list')
    .description('Tree view of all active agents')
    .action(() => {
      printBannerOnce()
      const agents = readAllAgents()
      printAgentTree(agents)
    })

  agent
    .command('tasks')
    .description('Shared task board from all agent sessions')
    .action(() => {
      printBannerOnce()
      const agents = readAllAgents()
      printTaskBoard(agents)
    })

  agent
    .command('log <role>')
    .description('Live-tail summarized log for an agent')
    .option('--last <n>', 'Print N most recent entries and exit', parseInt)
    .option('--raw', 'Skip summarization, show raw tool calls')
    .action(async (role: string, opts: { last?: number; raw?: boolean }) => {
      printBannerOnce()
      const agents = readAllAgents()

      if (opts.last) {
        await printLog(role, agents, opts)
        return
      }

      // Live-tail mode
      await printLog(role, agents, opts)

      const stop = watchSessions(async updated => {
        const entries = await summarizeToolCalls(
          (updated.find(a => a.role === role)?.toolCalls ?? []).slice(-5),
          { raw: opts.raw }
        )
        for (const e of entries) {
          const ts    = dim(`[${fmtTimestamp(e.timestamp)}]`)
          const label = labelColor(e.label)(e.label.padEnd(8))
          console.log(`${ts}  ${label} ${e.action}`)
          if (e.why) console.log(`${''.padEnd(12)}  ${dim('why:')}     ${dim(e.why)}`)
        }
      })

      process.on('SIGINT', () => { stop(); process.exit(0) })
      process.stdin.resume()
    })

  agent
    .command('status <role>')
    .description('Full detail card for an agent')
    .action(async (role: string) => {
      printBannerOnce()
      const agents = readAllAgents()
      await printStatus(role, agents)
    })

  agent
    .command('watch')
    .description('Compact live team view, refreshes every 2s')
    .action(() => {
      printBannerOnce()

      let agents = readAllAgents()
      printWatch(agents)

      const iv = setInterval(() => {
        agents = readAllAgents()
        printWatch(agents)
      }, 2000)

      const stop = watchSessions(updated => {
        agents = updated
        printWatch(agents)
      })

      process.on('SIGINT', () => {
        clearInterval(iv)
        stop()
        process.stdout.write('\n')
        process.exit(0)
      })
    })
}

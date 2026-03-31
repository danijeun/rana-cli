#!/usr/bin/env node
import { Command } from 'commander'
import { createRequire } from 'module'
import { ensureRanaDir } from './lib/config.js'
import { runMigrations } from './lib/migrate.js'
import { startSchedulerDaemon, runSchedulerLoop } from './lib/scheduler.js'
import { registerRun }     from './commands/run.js'
import { registerAccount } from './commands/account.js'
import { registerAgent }   from './commands/agent.js'
import { registerDash }    from './commands/dash.js'
import { registerHelp }   from './commands/help.js'
import { registerDocs }   from './commands/docs.js'
import { printBannerOnce } from './lib/banner.js'
import { checkAndUpdateTools } from './lib/updater.js'

// Handle daemon modes
if (process.argv.includes('--scheduler')) {
  runSchedulerLoop().catch(err => {
    process.stderr.write(String(err) + '\n')
    process.exit(1)
  })
} else if (process.argv.includes('--dash-server')) {
  const portArg = process.argv[process.argv.indexOf('--port') + 1]
  const port    = portArg ? parseInt(portArg, 10) : 4242
  import('./server/index.js').then(({ startServer }) => startServer(port)).catch(err => {
    process.stderr.write(String(err) + '\n')
    process.exit(1)
  })
} else {
  main().catch(err => {
    const msg = err instanceof Error ? err.message : String(err)
    process.stderr.write(`\nrana: ${msg}\n\nCheck your configuration or run rana help.\n`)
    process.exit(1)
  })
}

async function main() {
  ensureRanaDir()
  runMigrations()
  await checkAndUpdateTools()

  const require = createRequire(import.meta.url)
  const pkg     = require('../package.json') as { version: string; description: string }

  const program = new Command()

  program
    .name('rana')
    .description(pkg.description)
    .version(pkg.version, '-v, --version')
    .addHelpCommand(false)
    .helpOption('-h, --help', 'Show help')

  registerRun(program)
  registerAccount(program)
  registerAgent(program)
  registerDash(program)
  registerDocs(program)
  registerHelp(program)

  // No-args: show banner + brief help
  if (process.argv.length <= 2) {
    printBannerOnce()
    program.outputHelp()
    process.exit(0)
  }

  await program.parseAsync(process.argv)

  // Start scheduler after any command (idempotent)
  if (!process.argv.includes('--scheduler')) {
    startSchedulerDaemon()
  }
}

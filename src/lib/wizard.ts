import { input, select, confirm } from '@inquirer/prompts'
import chalk from 'chalk'
import { homedir } from 'os'
import { join } from 'path'
import { existsSync, mkdirSync } from 'fs'
import { saveAccount, validateAuthPath, isSubscription, type Account } from './accounts.js'
import { PROFILES_DIR } from './config.js'

const accent  = chalk.hex('#CC785C')
const success = chalk.hex('#7EC8A4')
const warn    = chalk.hex('#F5C07A')
const dim     = chalk.hex('#777777')
const info    = chalk.hex('#7AB8F5')

export async function runFirstRunWizard(): Promise<void> {
  console.log(accent.bold('Welcome to rana\n'))
  console.log(dim('No accounts found. Add your first one.\n'))

  let addAnother = true
  while (addAnother) {
    const account = await promptNewAccount()
    if (account) {
      saveAccount(account)
      console.log(success(`\n✔ "${account.name}" saved.`))
    }

    addAnother = await confirm({ message: 'Add another?', default: false })
    if (addAnother) console.log()
  }

  console.log(dim('\nRun ') + accent('rana switch claude') + dim(' to get started.\n'))
}

type LoginType = 'claudeai' | 'console' | 'sso' | 'existing'

async function promptClaudeAuth(name: string): Promise<{ authPath: string; profileDir?: string; loginType?: Account['loginType'] } | null> {
  const loginType = await select<LoginType>({
    message: 'Login type:',
    choices: [
      { name: 'Claude.ai subscription',         value: 'claudeai', description: 'Personal or Pro plan via claude.ai' },
      { name: 'Anthropic Console (API billing)', value: 'console',  description: 'Team/API usage via console.anthropic.com' },
      { name: 'SSO',                             value: 'sso',      description: 'Corporate single sign-on' },
      { name: 'Use existing config directory',   value: 'existing', description: 'Point to a ~/.claude dir already authenticated' },
    ],
  })

  if (loginType === 'existing') {
    const defaultDir = join(homedir(), '.claude')
    const authPath = await input({
      message: 'Config directory path:',
      default: defaultDir,
      validate: (v) => {
        const resolved = v.replace('~', homedir())
        return existsSync(resolved) || `Path not found: ${resolved}`
      },
    })
    return { authPath: authPath.replace('~', homedir()) }
  }

  const profileDir = join(PROFILES_DIR, name)
  mkdirSync(profileDir, { recursive: true })

  const flagMap: Record<string, string> = {
    claudeai: '--claudeai',
    console:  '--console',
    sso:      '--sso',
  }
  const flag = flagMap[loginType]

  console.log()
  console.log(info('Run this command in another terminal:'))
  console.log()
  console.log(`  CLAUDE_CONFIG_DIR=${profileDir} \\`)
  console.log(`    claude auth login ${flag}`)
  console.log()

  let credentialsFound = false
  while (!credentialsFound) {
    await input({ message: 'Press Enter when done…' })
    const credsPath = join(profileDir, '.credentials.json')
    try {
      if (existsSync(credsPath)) {
        credentialsFound = true
        console.log(success(`✔ Credentials found at ${credsPath}`))
      } else {
        throw new Error('empty')
      }
    } catch {
      console.log(warn(`⚠  No credentials found yet at ${profileDir}`))
      const retry = await confirm({ message: 'Try again?', default: true })
      if (!retry) return null
    }
  }

  return { authPath: profileDir, profileDir, loginType: loginType as Account['loginType'] }
}

async function promptCodexAuth(name: string): Promise<{ authPath: string; profileDir: string; loginType: Account['loginType'] } | null> {
  const loginType = await select<'chatgpt' | 'apikey'>({
    message: 'Codex login type:',
    choices: [
      { name: 'ChatGPT account (browser login)', value: 'chatgpt', description: 'Personal or Plus plan via ChatGPT' },
      { name: 'OpenAI API key',                   value: 'apikey',  description: 'Pay-per-token via OpenAI API' },
    ],
  })

  const profileDir = join(PROFILES_DIR, name)
  mkdirSync(profileDir, { recursive: true })

  if (loginType === 'chatgpt') {
    console.log()
    console.log(info('Run this command in another terminal:'))
    console.log()
    if (process.platform === 'win32') {
      console.log(`  $env:CODEX_HOME="${profileDir}"; codex login`)
    } else {
      console.log(`  CODEX_HOME=${profileDir} \\`)
      console.log(`    codex login`)
    }
    console.log()

    let credentialsFound = false
    while (!credentialsFound) {
      await input({ message: 'Press Enter when done…' })
      try {
        const { readdirSync } = await import('fs')
        const files = readdirSync(profileDir)
        if (files.length > 0) {
          credentialsFound = true
          console.log(success(`✔ Credentials found at ${profileDir}`))
        } else {
          throw new Error('empty')
        }
      } catch {
        console.log(warn(`⚠  No credentials found yet in ${profileDir}`))
        const retry = await confirm({ message: 'Try again?', default: true })
        if (!retry) return null
      }
    }

    return { authPath: profileDir, profileDir, loginType: 'chatgpt' }
  }

  // API key flow
  const apiKey = await input({
    message: 'OpenAI API key:',
    validate: (v) => v.trim().length > 0 || 'API key is required',
  })

  const { spawnSync } = await import('child_process')
  const spinner = (await import('ora')).default('Storing credentials…').start()

  const result = spawnSync('codex', ['login', '--with-api-key'], {
    input:    apiKey.trim(),
    env:      { ...process.env, CODEX_HOME: profileDir },
    timeout:  15_000,
    encoding: 'utf-8',
  })

  if (result.error || result.status !== 0) {
    spinner.fail(warn('Failed to store Codex credentials.'))
    const detail = result.stderr?.trim() || result.error?.message || 'unknown error'
    console.log(dim(`  ${detail}`))
    const retry = await confirm({ message: 'Try again with a different key?', default: true })
    if (retry) return promptCodexAuth(name)
    return null
  }

  spinner.succeed(success(`Credentials stored at ${profileDir}`))
  return { authPath: profileDir, profileDir, loginType: 'apikey' }
}

export async function promptNewAccount(): Promise<Account | null> {
  const name = await input({
    message: 'Account name:',
    validate: (v) => v.trim().length > 0 || 'Name is required',
  })

  const tool = await select<'claude' | 'codex'>({
    message: 'Tool:',
    choices: [
      { name: 'Claude Code', value: 'claude' },
      { name: 'Codex',       value: 'codex'  },
    ],
  })

  let authPath: string
  let profileDir: string | undefined
  let loginType: Account['loginType'] | undefined

  if (tool === 'claude') {
    const result = await promptClaudeAuth(name.trim())
    if (!result) return null
    authPath   = result.authPath
    profileDir = result.profileDir
    loginType  = result.loginType
  } else {
    const result = await promptCodexAuth(name.trim())
    if (!result) return null
    authPath   = result.authPath
    profileDir = result.profileDir
    loginType  = result.loginType
  }

  // Build a temporary account stub to check subscription type
  const stub = { loginType } as Account
  const sub  = isSubscription(stub)

  let budgetUsd      = 0
  let tokenCap: number | undefined
  let weeklyTokenCap: number | undefined

  if (sub) {
    const isClaude = loginType === 'claudeai' || loginType === 'sso'
    const defaultWeeklyCap  = isClaude ? '2000000'  : '500000'

    console.log()
    if (isClaude) {
      console.log(dim('  5h window cap is read automatically from your Claude config.'))
      console.log(dim('  For the weekly cap, run ') + accent('/usage') + dim(' in Claude Code to check your limit.'))
    } else {
      // Codex ChatGPT — ask for 5h window cap too since we can't auto-detect
      const defaultWindowCap = '100000'
      console.log(dim('  Check your limits by running ') + accent('/status') + dim(' in Codex.'))
      console.log()
      const windowCapStr = await input({
        message: '5h window token cap:',
        default: defaultWindowCap,
        validate: (v) => (parseInt(v, 10) > 0 ? true : 'Enter a positive integer'),
      })
      tokenCap = parseInt(windowCapStr, 10)
    }
    console.log()

    const weeklyCapStr = await input({
      message: 'Weekly token cap (0 to skip):',
      default: defaultWeeklyCap,
      validate: (v) => (parseInt(v, 10) >= 0 ? true : 'Enter 0 or a positive integer'),
    })
    const parsed = parseInt(weeklyCapStr, 10)
    weeklyTokenCap = parsed > 0 ? parsed : undefined
    budgetUsd = 0
  } else {
    // API: ask for dollar budget
    const budgetStr = await input({
      message: 'Monthly budget (USD):',
      default: '10',
      validate: (v) => (parseFloat(v) > 0 ? true : 'Enter a positive number'),
    })
    budgetUsd = parseFloat(budgetStr)
  }

  const account: Account = {
    name:      name.trim(),
    tool,
    authPath,
    profileDir,
    loginType,
    tokenCap,
    weeklyTokenCap,
    budgetUsd,
    createdAt: new Date().toISOString(),
  }

  if (!validateAuthPath(account)) {
    console.log(warn(`\n⚠  Could not validate auth path: ${authPath}`))
    const proceed = await confirm({ message: 'Save anyway?', default: false })
    if (!proceed) return null
  }

  return account
}

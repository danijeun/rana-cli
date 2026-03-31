import express from 'express'
import { createServer } from 'http'
import { WebSocketServer, WebSocket } from 'ws'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { readAllAgents, watchSessions, dismissWithSubagents, type AgentInfo } from '../lib/session-reader.js'
import { listAccounts, isSubscription } from '../lib/accounts.js'
import { getAllUsage } from '../lib/usage-db.js'
import { loadSchedulerState } from '../lib/scheduler.js'
import { SCHEDULER_STATE_PATH } from '../lib/config.js'
import { readLocalUsage } from '../lib/usage-reader.js'
import { summarizeToolCalls } from '../lib/summarizer.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

interface DashboardMessage {
  type: 'agents' | 'tasks' | 'usage' | 'log'
  data: unknown
}

async function buildPayload(): Promise<DashboardMessage[]> {
  const agents   = readAllAgents()
  const usage    = getAllUsage()
  const accounts = listAccounts()
  const state    = loadSchedulerState()

  const agentData = await Promise.all(agents.map(async a => ({
    ...a,
    toolCalls: undefined,
    logEntries: await summarizeToolCalls(a.toolCalls.slice(-50)),
  })))

  const usageData = accounts.map(acct => {
    let liveUsage = null
    if (acct.tool === 'claude') {
      try { liveUsage = readLocalUsage(acct.authPath) } catch { /* offline */ }
    }
    return {
      name:           acct.name,
      tool:           acct.tool,
      loginType:      acct.loginType,
      isSubscription: isSubscription(acct),
      snapshot:       state?.usage[acct.name] ?? null,
      dbUsage:        usage[acct.name] ?? null,
      window:         liveUsage?.window ?? null,
      period:         liveUsage?.period ?? null,
      daily:          liveUsage?.daily  ?? null,
      weekly:         liveUsage?.weekly ?? null,
    }
  })

  return [
    { type: 'agents', data: agentData },
    { type: 'tasks',  data: agents.flatMap(a => a.tasks) },
    { type: 'usage',  data: { accounts: usageData, schedulerState: state } },
  ]
}

export async function startServer(port = 4242): Promise<void> {
  const app    = express()
  const server = createServer(app)
  const wss    = new WebSocketServer({ server })

  const publicDir = join(__dirname, 'public')

  app.get('/', (_req, res) => {
    res.sendFile(join(publicDir, 'index.html'))
  })

  app.get('/changelog', (_req, res) => {
    res.sendFile(join(publicDir, 'changelog.html'))
  })

  app.get('/api/changelog', (_req, res) => {
    // Walk up from __dirname (dist/server/) to find CHANGELOG.md
    const candidates = [
      join(__dirname, '../../CHANGELOG.md'),       // dist/server/ → root
      join(__dirname, '../../../CHANGELOG.md'),     // in case of extra nesting
    ]
    const found = candidates.find(p => existsSync(p))
    if (!found) { res.json({ markdown: '' }); return }
    res.json({ markdown: readFileSync(found, 'utf-8') })
  })

  app.get('/api/status', async (_req, res) => {
    const payload = await buildPayload()
    res.json(payload)
  })

  app.use(express.json())

  app.post('/api/kill', (req, res) => {
    const { pid, sessionId } = req.body as { pid?: number; sessionId?: string }
    if (!pid || typeof pid !== 'number') {
      res.status(400).json({ error: 'pid required' })
      return
    }
    try {
      process.kill(pid, 'SIGTERM')
      if (sessionId) dismissWithSubagents(sessionId)
      console.log(`[rana dash] killed session ${sessionId ?? '?'} (pid ${pid})`)
      res.json({ ok: true, pid })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      res.status(500).json({ error: msg })
    }
  })

  app.post('/api/switch', (req, res) => {
    const { accountName } = req.body as { accountName?: string }
    if (!accountName) { res.status(400).json({ error: 'accountName required' }); return }

    const accounts = listAccounts()
    if (!accounts.find(a => a.name === accountName)) {
      res.status(404).json({ error: 'Account not found' }); return
    }

    const existing = loadSchedulerState()
    const updated = {
      ...(existing ?? { usage: {}, reason: 'manual' }),
      previousAccount: existing?.activeAccount,
      activeAccount: accountName,
      reason: 'manual switch via dashboard',
      lastUpdated: new Date().toISOString(),
    }
    writeFileSync(SCHEDULER_STATE_PATH, JSON.stringify(updated, null, 2))
    broadcast().catch(() => undefined)
    res.json({ ok: true })
  })

  app.post('/api/dismiss', (req, res) => {
    const { sessionId } = req.body as { sessionId?: string }
    if (!sessionId) { res.status(400).json({ error: 'sessionId required' }); return }
    dismissWithSubagents(sessionId)
    broadcast().catch(() => undefined)
    res.json({ ok: true })
  })

  const clients = new Set<WebSocket>()

  wss.on('connection', async (ws: WebSocket) => {
    clients.add(ws)
    ws.on('close', () => clients.delete(ws))

    // Send initial payload
    const initial = await buildPayload()
    ws.send(JSON.stringify(initial))
  })

  async function broadcast(): Promise<void> {
    if (clients.size === 0) return
    const payload = await buildPayload()
    const msg = JSON.stringify(payload)
    for (const ws of clients) {
      if (ws.readyState === WebSocket.OPEN) ws.send(msg)
    }
  }

  // Watch for session file changes
  const stopWatch = watchSessions(() => { broadcast().catch(() => undefined) })

  // Also broadcast on a 5s heartbeat in case chokidar misses something
  const interval = setInterval(() => { broadcast().catch(() => undefined) }, 5000)

  server.on('close', () => {
    stopWatch()
    clearInterval(interval)
  })

  await new Promise<void>((resolve, reject) => {
    server.listen(port, () => resolve())
    server.on('error', reject)
  })

  // Keep alive
  process.on('SIGINT', () => {
    server.close()
    process.exit(0)
  })
}

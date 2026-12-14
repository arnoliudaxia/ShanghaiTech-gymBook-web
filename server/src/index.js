import './env.js'
import path from 'node:path'
import fs from 'node:fs'
import { ROOT } from './env.js'
import { refresh, snapshot } from './service.js'
import { startScheduler } from './scheduler.js'
import { createPersonalContext } from './personal-context.js'
import { createApp } from './app.js'
import { sessionTtlFromEnv } from './session-config.js'
import { createDevAutoLogin } from './dev-auto-login.js'

const PORT = Number(process.env.GYMBOOK_PORT || process.env.PORT || 8787)
const INCLUDE_ALL = process.env.INCLUDE_ALL === '1'
const production = process.env.NODE_ENV === 'production'
// Proxy trust also controls client IP for rate limiting, independent of TLS enforcement.
const trustProxy = process.env.TRUST_PROXY === '1' ? 1 : process.env.TRUST_PROXY === 'true' ? true : process.env.TRUST_PROXY ? process.env.TRUST_PROXY.split(',').map(s => s.trim()).filter(Boolean) : false
const scheduler = startScheduler({ handler: () => refresh({ includeAll: INCLUDE_ALL, trigger: 'cron' }) })
// 会话寿命可配：只延长内存会话与 cookie 的存活时间，不写任何凭据到磁盘。
// 仅开发期（GYMBOOK_DEV_AUTO_LOGIN=1 且非生产）自动用环境变量账号建立个人会话，
// 省去改代码后手动登录。生产环境永远关闭。
const devAutoLogin = createDevAutoLogin({ env: process.env, production,
  enabled: process.env.GYMBOOK_DEV_AUTO_LOGIN === '1' })
const { warnings: sessionWarnings, ...sessionTtl } = sessionTtlFromEnv(process.env)
for (const warning of sessionWarnings) console.warn(`[session] ${warning}`)
const dist = path.join(ROOT, 'web/dist')
const app = createApp({
  collector: { snapshot, scheduleOf: () => scheduler.describe() },
  createPersonalContext, production, port: PORT,
  allowedOrigins: process.env.ALLOWED_ORIGINS,
  trustProxy,
  sessionOptions: sessionTtl,
  devAutoLogin,
  staticDir: fs.existsSync(path.join(dist, 'index.html')) ? dist : undefined,
})
app.listen(PORT, () => {
  console.log(`[gymbook] server listening on port ${PORT}`)
  if (!snapshot().data) void refresh({ includeAll: INCLUDE_ALL, trigger: 'boot' })
})
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => {
  scheduler.stop()
  app.locals.browserSessions.close()
  process.exit(0)
})

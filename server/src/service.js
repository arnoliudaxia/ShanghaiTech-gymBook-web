/**
 * 采集服务：登录 → 发现分类 → 并发拉取 3 天 × 11 时段 → 组装快照并缓存
 *
 * 触发来源只有两种：
 *   - cron 规则文件（server/src/scheduler.js 按 cron.txt 定时调用）
 *   - CLI 一次性采集（server/src/refresh.js；网页不提供手动刷新接口）
 * 前端不再触发采集，只读取快照。
 */
import './env.js'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT } from './env.js'
import { AuthLostError, TreeClient, loginOa, SLOTS } from './oa.js'
import { refreshErrorClass, refreshErrorText, refreshFailure } from './refresh-error.js'
import { createSessionRecovery, createOaReadonlyFetch } from './oa-readonly.js'
import { writeJsonAtomic } from './json-file.js'

const USER = process.env.MYUSERNAME
const PASS = process.env.PASSWORD
const configuredConcurrency = Number(process.env.CONCURRENCY ?? 6)
const CONCURRENCY = Number.isSafeInteger(configuredConcurrency) && configuredConcurrency > 0 ? configuredConcurrency : 6
if (process.env.CONCURRENCY !== undefined && configuredConcurrency !== CONCURRENCY) {
  console.warn(`[refresh] CONCURRENCY=${process.env.CONCURRENCY} 无效，已使用默认值 6（须为正整数）`)
}
const CACHE_FILE = path.join(ROOT, 'server/data/snapshot.json')
const SESSION_FILE = path.join(ROOT, 'server/data/session.json')

/**
 * 只采集这几类场馆（与 OA 预约表单的「场馆类型」一致）。
 * 舞蹈房/拳击房/健美操房/跆拳道房以及室外场地都不在预约范围内，直接忽略。
 */
const ALLOWED_VENUES = new Set(['羽毛球场', '乒乓球场', '网球场', '匹克球场', '排球场'])
export const venueAllowed = (name) => ALLOWED_VENUES.has(String(name ?? '').replace(/^室内/, ''))

export const state = {
  status: 'idle', // idle | loading | ready | error
  data: null,
  error: null,
  errorClass: null, // 稳定分类码，仅服务端日志使用
  trigger: null, // cron | manual
  startedAt: 0,
  finishedAt: 0,
  progress: { done: 0, total: 0 },
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function pool(items, limit, fn) {
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor++]
      await fn(item)
    }
  })
  await Promise.all(workers)
}

/** 以 Asia/Shanghai 为准的最近 N 天日期字符串 */
export function recentDates(days = 3) {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
  const now = Date.now()
  return Array.from({ length: days }, (_, i) => fmt.format(new Date(now + i * 86400000)))
}

/* ----------------------------------------------------------- 认证会话 */
/**
 * 会话只登录一次，持久化到 server/data/session.json 后反复复用，
 * 仅在服务端判定失效（AuthLostError）时才重新认证。
 * 避免每 10 分钟打一次 CAS 触发风控。
 */
const session = { cookie: null, savedAt: 0, lastLoginAt: 0, logins: 0, uses: 0 }
const sessionRecovery = createSessionRecovery({
  session,
  login: () => loginOa(USER, PASS),
  persist: persistSession,
  readDiskCookie,
})

function persistSession() {
  try {
    fs.mkdirSync(path.dirname(SESSION_FILE), { recursive: true })
    writeJsonAtomic(SESSION_FILE, { ...session, cookie: session.cookie })
  } catch (err) {
    console.warn(`[auth] 会话写入失败：${err.message}`)
  }
}

function restoreSession() {
  try {
    if (!fs.existsSync(SESSION_FILE)) return
    const saved = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'))
    if (!saved?.cookie) return
    session.cookie = saved.cookie
    session.savedAt = saved.savedAt || 0
    session.lastLoginAt = saved.lastLoginAt || 0
    session.logins = saved.logins || 0
    session.uses = saved.uses || 0
    console.log(`[auth] 已载入上次会话（保存于 ${fmtTime(session.savedAt)}，已复用 ${session.uses} 轮）`)
  } catch (err) {
    console.warn(`[auth] 会话读取失败：${err.message}`)
  }
}

const fmtTime = (ts) =>
  ts ? new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' }).format(new Date(ts)) : '—'

/** 取可用会话：有缓存直接复用，没有才登录（并发调用只登录一次） */
export async function ensureSession(options = {}) {
  return sessionRecovery.ensureSession(options)
}

function readDiskCookie() {
  try {
    if (!fs.existsSync(SESSION_FILE)) return null
    return JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'))?.cookie ?? null
  } catch {
    return null
  }
}

export async function relogin(reason, expectedCookie) {
  return sessionRecovery.relogin(reason, expectedCookie)
}

// Application list/detail adapters may use this directly: GET-only, bounded
// background renewal. Never use it for cancellation actions or submission.
export const oaReadonlyFetch = createOaReadonlyFetch({
  ensureSession, relogin, noteAuthFailure: sessionRecovery.noteAuthFailure,
})

export function sessionInfo() {
  return {
    hasCookie: Boolean(session.cookie),
    savedAt: session.savedAt || null,
    lastLoginAt: session.lastLoginAt || null,
    logins: session.logins,
    uses: session.uses,
    ageSeconds: session.savedAt ? Math.round((Date.now() - session.savedAt) / 1000) : null,
  }
}

/* ----------------------------------------------------------- 快照落盘 */
function persist(data) {
  try {
    fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true })
    writeJsonAtomic(CACHE_FILE, data)
  } catch (err) {
    console.warn(`[cache] 快照写入失败：${err.message}`)
  }
}

function restore() {
  try {
    if (!fs.existsSync(CACHE_FILE)) return
    const data = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'))
    if (!data?.venues?.length) return
    state.data = data
    state.status = 'ready'
    state.finishedAt = Date.parse(data.generatedAt) || Date.now()
    console.log(`[cache] 已载入上次快照：${data.venues.length} 个场馆 / ${data.dates.length} 天（${data.generatedAt}）`)
  } catch (err) {
    console.warn(`[cache] 快照读取失败：${err.message}`)
  }
}

restore()
restoreSession()

/* ----------------------------------------------------------- 采集 */
export async function refresh({ days = 3, trigger = 'manual' } = {}) {
  if (state.status === 'loading') return state

  state.status = 'loading'
  state.error = null
  state.errorClass = null
  state.trigger = trigger
  state.startedAt = Date.now()
  state.progress = { done: 0, total: 0 }

  try {
    if (!USER || !PASS) throw refreshFailure('未配置 MYUSERNAME / PASSWORD', 'unconfigured')

    let treeCookie = await ensureSession()
    let tree = new TreeClient(treeCookie)

    let all
    try {
      all = await tree.discover()
    } catch (err) {
      if (!(err instanceof AuthLostError)) throw err
      treeCookie = await relogin('发现场馆分类时认证失效', treeCookie)
      tree = new TreeClient(treeCookie)
      all = await tree.discover()
    }
    if (!all.length) throw refreshFailure('未发现任何场馆分类，接口可能又变了', 'discovery_empty')

    // 只有这 5 类场馆支持在线预约；children > 0 表示有具体子场地，
    // 逐片查空闲才有意义（整体预约型场馆只返回一个“能不能约”的布尔值）。
    const venues = all.filter((v) => venueAllowed(v.name) && v.children > 0)

    // 场地树静态列表：名称 → 节点 id，预约时作为 field31883 提交
    for (const venue of venues) {
      try {
        const kids = await tree.children(venue)
        venue.courtIds = kids ? Object.fromEntries(kids.map((k) => [k.name, k.id])) : {}
      } catch {
        venue.courtIds = {}
      }
      await sleep(20)
    }
    const skipped = all.filter((v) => !venues.includes(v)).map((v) => v.name)
    const dates = recentDates(days)

    const cells = new Map()
    const tasks = []
    for (const venue of venues) {
      for (const date of dates) {
        for (let slot = 1; slot <= SLOTS.length; slot++) tasks.push({ venue, date, slot })
      }
    }
    state.progress.total = tasks.length

    const keyOf = (t) => `${t.venue.id}|${t.date}|${t.slot}`
    const authLost = []   // 登录态失效的格子
    const unreachable = [] // 网络/超时的格子

    const collect = async (list, { countProgress }) => {
      await pool(list, CONCURRENCY, async (task) => {
        try {
          const courts = await tree.cell(task.venue, task.date, task.slot)
          if (courts === null) unreachable.push(task)
          else cells.set(keyOf(task), courts)
        } catch (err) {
          if (err instanceof AuthLostError) authLost.push(task)
          else throw err
        }
        if (countProgress) state.progress.done++
        await sleep(10)
      })
    }

    await collect(tasks, { countProgress: true })

    // 认证失效：重新登录一次，只重试受影响的格子（不重跑整轮，省 OA 请求）
    if (authLost.length) {
      console.warn(`[refresh] 采集中登录态失效，${authLost.length} 个格子受影响，重新认证后重试`)
      treeCookie = await relogin('采集途中认证失效', treeCookie)
      tree = new TreeClient(treeCookie)
      await collect(authLost.splice(0), { countProgress: false })
      if (authLost.length) throw refreshFailure(`登录态反复失效，${authLost.length} 个格子未能取到`, 'auth_lost_repeat')
    }

    const missing = tasks.length - cells.size
    const missRatio = missing / tasks.length
    if (missRatio > 0.2) {
      // 数据太残缺，宁可不更新，也不要用错的“全约满”覆盖上次快照
      throw refreshFailure(`采集失败过多（${missing}/${tasks.length}），已保留上次快照`, 'too_many_missing')
    }
    if (missing > 0) console.warn(`[refresh] 有 ${missing} 个格子未取到，标记为 null（前端显示「未获取」）`)

    const data = {
      generatedAt: new Date().toISOString(),
      timezone: 'Asia/Shanghai',
      dates,
      slots: SLOTS,
      skipped,
      missing,
      venues: venues.map((v) => ({
        ...v,
        availability: Object.fromEntries(
          dates.map((date) => [
            date,
            Object.fromEntries(SLOTS.map((label, i) => [label, cells.get(`${v.id}|${date}|${i + 1}`) ?? null])),
          ])
        ),
      })),
    }

    state.data = data
    state.status = 'ready'
    state.finishedAt = Date.now()
    session.uses += 1
    persistSession()
    persist(data)
  } catch (err) {
    state.status = 'error'
    // 只把白名单来源的文案放进 state.error；上游原始 message 只出现在服务端日志的分类码里。
    state.error = refreshErrorText(err)
    state.errorClass = refreshErrorClass(err)
    console.warn(`[refresh] 采集失败（${state.errorClass}）`)
    state.finishedAt = Date.now()
  }
  return state
}

export function snapshot() {
  return {
    status: state.status,
    error: state.error,
    trigger: state.trigger,
    progress: state.progress,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    data: state.data,
  }
}
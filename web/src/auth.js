import { reactive, readonly } from 'vue'

const state = reactive({ ready: false, authenticated: false, user: null, sessionVersion: '', generation: 0, busy: false, error: '', mutationWarning: '' })
export const auth = readonly(state)
let csrfToken = ''
let revision = 0
let pendingRefresh
let channel
let stopSync
let refreshQueued = false
export class StaleIdentityError extends Error {
  constructor() { super('身份已变化，已忽略旧请求结果；已发出的操作不会自动重试。'); this.name = 'StaleIdentityError' }
}
export const identityGeneration = () => state.generation
export function assertIdentity(generation) {
  if (generation !== state.generation) throw new StaleIdentityError()
}
export const isStaleIdentity = error => error instanceof StaleIdentityError
export const csrf = () => csrfToken
function clearIdentity() {
  state.generation++
  state.authenticated = false
  state.user = null
  state.sessionVersion = ''
  csrfToken = ''
}
function apply(body) {
  if (typeof body?.authenticated !== 'boolean' || typeof body.csrfToken !== 'string' || typeof body.sessionVersion !== 'string' || (body.authenticated && typeof body.user?.account !== 'string')) throw new Error('账号服务响应无效')
  if (body.authenticated !== state.authenticated || body.sessionVersion !== state.sessionVersion || body.user?.account !== state.user?.account) state.generation++
  state.authenticated = body.authenticated
  state.user = body.authenticated ? { account: body.user?.account } : null
  state.sessionVersion = body.sessionVersion
  csrfToken = body.csrfToken
  state.ready = true
}
/**
 * 读取账号状态。这里区分两类失败，因为它们的含义完全不同：
 * transport —— 服务端根本没给出答案（断网、超时、5xx、响应不是 JSON、请求被来源校验拦下），
 *              身份处于「未知」，不能据此判定未登录。
 * 其余        —— 服务端明确回答了「这个会话不存在」，可以据此清理身份。
 * 两者的区别决定了调用方是否允许推进 generation（详见 refreshSession）。
 */
async function statusRequest() {
  let response
  try {
    response = await fetch('/api/auth/session', { credentials: 'same-origin', cache: 'no-store' })
  } catch (cause) {
    throw Object.assign(new Error('无法读取账号状态'), { transport: true, cause })
  }
  let body
  try { body = await response.json() } catch (cause) {
    // 代理或网关返回了 HTML 之类的非 JSON 响应，等价于上游答不上来。
    throw Object.assign(new Error('账号服务响应无效'), { transport: true, cause })
  }
  // 5xx 没有评判会话；ORIGIN_REJECTED 是来源校验失败，也没有评判会话。
  if (response.status >= 500 || body?.code === 'ORIGIN_REJECTED')
    throw Object.assign(new Error(body?.message || '账号服务暂不可用'), { transport: true })
  if (!response.ok || !body.ok) throw new Error(body?.message || '无法读取账号状态')
  return body
}
export function refreshSession() {
  if (state.busy) return Promise.reject(new StaleIdentityError())
  if (pendingRefresh) return pendingRefresh
  const ticket = revision
  const task = (async () => {
    try {
      const body = await statusRequest()
      if (ticket !== revision) throw new StaleIdentityError()
      apply(body)
      state.error = ''
      return body
    } catch (error) {
      if (ticket === revision && !isStaleIdentity(error)) {
        state.ready = true
        if (error.transport) {
          // 服务端没有回答：保留上一次已知身份，绝不让 generation 前进。
          // 若会话真的失效，任何一个个人请求都会拿到 401 AUTH_REQUIRED 并走 expireSession，
          // 因此这里不清身份不会漏掉真正的登出。
          state.error = '暂时无法连接账号服务，登录状态已保留，稍后会自动重试。'
        } else {
          clearIdentity()
          state.error = '无法确认账号状态，请重新检查或登录。'
        }
      }
      throw error
    }
  })()
  pendingRefresh = task
  task.finally(() => { if (pendingRefresh === task) pendingRefresh = null }).catch(() => {})
  return task
}
/**
 * 已发出、但本页再也拿不到结果的高危操作（提交/撤销）提示。
 * 它必须放在应用级状态里：身份一变 VenueGrid / ApplicationsPanel 会被 :key 卸载重挂，
 * 组件内的 feedback 会随旧实例一起消失；而 apply() 又会清掉 state.error，
 * 所以只有这个字段能在重挂后仍然把「去 OA 核实」这句话留在页面上。
 */
export function warnUnconfirmedMutation() {
  state.mutationWarning = '上一次提交或撤销可能已经到达 OA，但本页无法确认结果。请到 OA「我的请求」核实，请勿直接重复提交。'
}
export function clearMutationWarning() { state.mutationWarning = '' }
function notify() { channel?.postMessage('identity-changed') }
export function expireSession(generation) {
  assertIdentity(generation)
  revision++
  clearIdentity()
  state.error = '本站登录已失效，请重新登录。已发出的操作不会自动重试。'
  notify()
}
/** 服务端发现 cookie 已切换：先同步清空，废弃并发旧 status，再仅刷新身份。 */
export function identityChanged(generation) {
  assertIdentity(generation)
  revision++
  pendingRefresh = null
  clearIdentity()
  state.error = '账号身份已变化，已忽略旧请求结果。请核对当前账号，操作不会自动重试。'
  notify()
  refreshSession().catch(() => {})
}
async function changeSession(path, payload) {
  if (state.busy) throw new Error('账号操作进行中，请稍候')
  const location = typeof window !== 'undefined' ? window.location : null
  const loopback = location?.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]', '::1'].includes(location.hostname)
  if (path.endsWith('/login') && location && location.protocol !== 'https:' && !loopback) {
    state.error = '请通过 HTTPS 打开本站后登录，非回环 HTTP 页面仅支持公共查询。'
    throw new Error(state.error)
  }
  state.busy = true
  state.error = ''
  const ticket = ++revision
  pendingRefresh = null
  // 开始切换即卸载个人界面，连同同账号重新登录也不复用旧状态。
  clearIdentity()
  try {
    const preSession = await statusRequest()
    if (ticket !== revision) throw new StaleIdentityError()
    csrfToken = preSession.csrfToken
    const response = await fetch(path, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
      body: JSON.stringify(payload),
    })
    const body = await response.json()
    if (ticket !== revision) throw new StaleIdentityError()
    if (!response.ok || !body.ok) {
      // 只展示本站 API 明确提供的公开说明，不暴露网络异常或代理响应详情。
      const publicMessage = body?.ok === false && typeof body.message === 'string' ? body.message.trim() : ''
      const codeMessage = {
        CAPTCHA_REQUIRED: '统一认证要求验证码，请先手动完成登录后再试。',
      }[body?.code] || ''
      const effectiveMessage = publicMessage || codeMessage
      const error = new Error(effectiveMessage || '账号操作失败，请检查后重试')
      error.code = body?.code || ''
      error.publicMessage = effectiveMessage
      throw error
    }
    apply(body)
    // 新的登录/登出是用户明确的新动作，旧的操作提示不再适用。
    clearMutationWarning()
  } catch (error) {
    if (ticket === revision) {
      clearIdentity()
      state.error = (isStaleIdentity(error) ? error.message : error.publicMessage) || '账号操作失败，请检查账号、网络或服务状态后重试。'
    }
    throw error
  } finally {
    if (ticket === revision) {
      state.busy = false; state.ready = true; notify()
      if (refreshQueued) { refreshQueued = false; refreshSession().catch(() => {}) }
    }
  }
}
export const login = (username, password) => changeSession('/api/auth/login', { username, password })
export const logout = () => changeSession('/api/auth/logout', {})

/**
 * 开发期自动登录。服务端只在非生产且显式开关时提供 /api/auth/dev-login，
 * 否则返回 404——前端据此完全静默，生产页面不会收到任何额外请求语义。
 * 凭据只存在于服务端环境变量，前端不接触也不存储。
 */
export async function devAutoLogin() {
  if (state.busy || state.authenticated) return null
  const ticket = revision
  try {
    // 复用 startAuthSync 已在执行的刷新，避免启动时重复请求 /api/auth/session。
    const pre = await refreshSession()
    if (ticket !== revision) return null
    if (pre.authenticated) { apply(pre); return pre }
    const response = await fetch('/api/auth/dev-login', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': pre.csrfToken },
      body: '{}',
    })
    // 生产/未配置时服务端返回 404，静默放弃，不写入 state.error。
    if (!response.ok) return null
    const body = await response.json().catch(() => null)
    if (ticket !== revision || !body?.ok) return null
    apply(body)
    notify()
    return body
  } catch {
    // 自动登录失败绝不能挡住页面正常的匿名浏览。
    return null
  }
}
// 页面开着但只是看表格时也算活动，否则会被服务端判为空闲超时。
// 只延长会话寿命，不轮换身份，因此不会打断正在进行的预约提交。
const HEARTBEAT_MS = 10 * 60_000
// 只广播无秘密通知；身份、token、密码均不写入浏览器存储。
export function startAuthSync() {
  if (stopSync) return stopSync
  let heartbeat
  const refresh = () => {
    if (state.busy) { refreshQueued = true; return }
    refreshSession().catch(() => {})
  }
  const beat = () => {
    // 后台标签页不发请求；繁忙时让调用方排队，避免与登录/登出交错。
    if (state.busy || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return
    refreshSession().catch(() => {})
  }
  if (typeof window !== 'undefined') {
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel('gymbook.auth')
      channel.onmessage = event => { if (event.data === 'identity-changed') refresh() }
    }
    window.addEventListener('focus', refresh)
    heartbeat = setInterval(beat, HEARTBEAT_MS)
    heartbeat?.unref?.()
    // 迁移清除旧版本联系人缓存，不再跨身份使用。
    try { window.localStorage.removeItem('gymbook.booking.form') } catch {}
  }
  refresh()
  // 仅 Vite 开发构建尝试开发登录；生产构建不会发出必为 404 的请求。
  if (import.meta.env?.DEV) void devAutoLogin()
  stopSync = () => {
    if (typeof window !== 'undefined') window.removeEventListener('focus', refresh)
    clearInterval(heartbeat)
    channel?.close(); channel = null; stopSync = null
  }
  return stopSync
}

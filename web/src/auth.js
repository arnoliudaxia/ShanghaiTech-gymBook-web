import { reactive, readonly } from 'vue'

const state = reactive({ ready: false, authenticated: false, user: null, sessionVersion: '', generation: 0, busy: false, error: '' })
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
async function statusRequest() {
  const response = await fetch('/api/auth/session', { credentials: 'same-origin', cache: 'no-store' })
  const body = await response.json()
  if (!response.ok || !body.ok) throw new Error(body.message || '无法读取账号状态')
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
    } catch (error) {
      if (ticket === revision && !isStaleIdentity(error)) {
        clearIdentity()
        state.ready = true
        state.error = '无法确认账号状态，请重新检查或登录。'
      }
      throw error
    }
  })()
  pendingRefresh = task
  task.finally(() => { if (pendingRefresh === task) pendingRefresh = null }).catch(() => {})
  return task
}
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
        LOGIN_LIMITED: '登录过于频繁，请五分钟后重试',
        CAPTCHA_REQUIRED: '统一认证要求验证码，请先手动完成登录后再试。',
      }[body?.code] || ''
      const effectiveMessage = publicMessage || codeMessage
      const error = new Error(effectiveMessage || '账号操作失败，请检查后重试')
      error.code = body?.code || ''
      error.publicMessage = effectiveMessage
      throw error
    }
    apply(body)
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

// 只广播无秘密通知；身份、token、密码均不写入浏览器存储。
export function startAuthSync() {
  if (stopSync) return stopSync
  const refresh = () => {
    if (state.busy) { refreshQueued = true; return }
    refreshSession().catch(() => {})
  }
  if (typeof window !== 'undefined') {
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel('gymbook.auth')
      channel.onmessage = event => { if (event.data === 'identity-changed') refresh() }
    }
    window.addEventListener('focus', refresh)
    // 迁移清除旧版本联系人缓存，不再跨身份使用。
    try { window.localStorage.removeItem('gymbook.booking.form') } catch {}
  }
  refresh()
  stopSync = () => {
    if (typeof window !== 'undefined') window.removeEventListener('focus', refresh)
    channel?.close(); channel = null; stopSync = null
  }
  return stopSync
}

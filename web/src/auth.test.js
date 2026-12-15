import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse, compileScript } from '@vue/compiler-sfc'
import { createSSRApp } from 'vue'
import { renderToString } from '@vue/server-renderer'

const session = (account = null, version = 'guest') => ({ ok: true, authenticated: !!account, user: account ? { account } : null, csrfToken: `token-${version}`, sessionVersion: version })
const response = (body, status = 200, version = body?.sessionVersion ?? null) => ({
  ok: status < 400, status,
  headers: new Headers(version === null ? {} : { 'X-Session-Version': version }),
  json: async () => body,
})
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
let counter = 0
async function fixture(t) {
  const authUrl = new URL(`./auth.js?test=${counter++}`, import.meta.url).href
  const auth = await import(authUrl)
  const apiSource = readFileSync(new URL('./api.js', import.meta.url), 'utf8').replace("'./auth.js'", JSON.stringify(authUrl))
  const api = await import(`data:text/javascript;base64,${Buffer.from(apiSource).toString('base64')}`)
  const previousFetch = globalThis.fetch
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const previousSessionStorage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  const forbidden = { getItem() { throw new Error('storage read forbidden') }, setItem() { throw new Error('password storage forbidden') } }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: forbidden })
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: forbidden })
  let cookie = session()
  const calls = []
  let handler = (url) => response(cookie)
  globalThis.fetch = async (url, options = {}) => { calls.push({ url, ...options }); return handler(url, options) }
  t.after(() => {
    globalThis.fetch = previousFetch
    for (const [key, descriptor] of [['localStorage', previousStorage], ['sessionStorage', previousSessionStorage]]) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  return { ...auth, api, calls, cookie: value => { cookie = value }, handle: value => { handler = value } }
}

test('bootstrap obtains guest pre-session CSRF; login/logout use JSON cookie credentials, no storage', async t => {
  const f = await fixture(t)
  await f.refreshSession()
  assert.equal(f.auth.authenticated, false)
  assert.equal(f.auth.ready, true)
  assert.equal(f.csrf(), 'token-guest')
  f.handle((url, options) => response(url.endsWith('/login') ? session('A', 'v1') : url.endsWith('/logout') ? session(null, 'v2') : session()))
  await f.login('A', 'secret-password')
  assert.equal(f.auth.user.account, 'A')
  assert.equal(f.auth.sessionVersion, 'v1')
  assert.ok(!JSON.stringify(f.auth).includes('secret-password'))
  const login = f.calls.find(call => call.url.endsWith('/login'))
  assert.deepEqual(JSON.parse(login.body), { username: 'A', password: 'secret-password' })
  assert.equal(login.headers['X-CSRF-Token'], 'token-guest')
  assert.equal(login.headers['Content-Type'], 'application/json')
  await f.logout()
  assert.equal(f.auth.authenticated, false)
  assert.equal(f.auth.sessionVersion, 'v2')
  assert.ok(f.calls.every(call => call.credentials === 'same-origin'))
})

test('late bootstrap cannot overwrite login; concurrent logout is rejected without sending mutation', async t => {
  const f = await fixture(t)
  const late = deferred()
  f.handle(() => late.promise)
  const bootstrap = f.refreshSession()
  f.handle(url => response(url.endsWith('/login') ? session('B', 'b1') : session()))
  const login = f.login('B', 'secret')
  await assert.rejects(f.logout(), /进行中/)
  await login
  late.resolve(response(session('A', 'old')))
  await assert.rejects(bootstrap, { name: 'StaleIdentityError' })
  assert.equal(f.auth.user.account, 'B')
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 1)
})

test('HTTP permits exact loopback hosts only; remote HTTP never sends password', async t => {
  const f = await fixture(t)
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else delete globalThis.window
  })
  f.handle(url => response(url.endsWith('/login') ? session('dev', 'dev1') : session()))
  for (const hostname of ['localhost', '127.0.0.1', '[::1]']) {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { protocol: 'http:', hostname } } })
    await f.login('dev', 'offline-secret')
    assert.equal(f.auth.authenticated, true)
  }
  const mutations = f.calls.filter(call => call.method === 'POST').length
  for (const hostname of ['example.com', 'localhost.example.com', '192.168.1.1']) {
    window.location.hostname = hostname
    await assert.rejects(f.login('dev', 'offline-secret'), /HTTPS/)
  }
  assert.equal(f.calls.filter(call => call.method === 'POST').length, mutations)
})

test('failed login/logout clear personal UI and never retry mutation', async t => {
  const f = await fixture(t)
  await f.refreshSession()
  f.handle(url => url.endsWith('/session') ? response(session()) : response({ ok: false, message: 'denied' }, 401))
  await assert.rejects(f.login('A', 'wrong'))
  assert.equal(f.auth.authenticated, false)
  assert.equal(f.auth.busy, false)
  await assert.rejects(f.logout())
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 2)
  assert.ok(f.auth.error)
})

test('captcha challenge rides on the thrown error only, not in reactive auth state', async t => {
  const f = await fixture(t)
  await f.refreshSession()
  const message = '统一认证要求验证码。请先在统一认证页面手动登录并完成验证码，然后返回这里重试。'
  f.handle(url => url.endsWith('/session') ? response(session()) : response({ ok: false, code: 'CAPTCHA_REQUIRED', message }, 409))
  await assert.rejects(f.login('A', 'secret-password'), error => error.code === 'CAPTCHA_REQUIRED' && error.message === message)
  assert.equal(f.auth.error, message)
  assert.equal(f.auth.authenticated, false)
  assert.equal(f.auth.user, null)
  assert.equal(f.auth.busy, false)
  // 验证码状态不进入全局响应式状态，也不携带任何跳转地址。
  assert.ok(!('errorCode' in f.auth) && !('manualLoginUrl' in f.auth))
  assert.equal(JSON.stringify(f.auth).includes('ids.shanghaitech'), false)
  // 验证码要求绝不自动重试登录。
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 1)
  assert.equal(f.csrf(), '')
})

test('login failure exposes the server error message and no captcha code', async t => {
  const f = await fixture(t)
  await f.refreshSession()
  f.handle(url => url.endsWith('/session') ? response(session()) : response({ ok: false, code: 'LOGIN_FAILED', message: '登录失败，请检查账号密码或稍后重试' }, 502))
  await assert.rejects(f.login('A', 'wrong'), error => error.code === 'LOGIN_FAILED')
  assert.equal(f.auth.error, '登录失败，请检查账号密码或稍后重试')
  assert.doesNotMatch(f.auth.error, /验证码/)
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 1)
})

test('an unknown login code without a public message falls back to generic advice', async t => {
  const f = await fixture(t)
  await f.refreshSession()
  f.handle(url => url.endsWith('/session') ? response(session()) : response({ ok: false, code: 'UNKNOWN_CODE' }, 429))
  await assert.rejects(f.login('A', 'wrong'), error => error.code === 'UNKNOWN_CODE' && error.publicMessage === '')
  assert.equal(f.auth.error, '账号操作失败，请检查账号、网络或服务状态后重试。')
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 1)
})

for (const kind of ['resolve', 'reject']) test(`account switch rejects late business ${kind}, including same account new version`, async t => {
  const f = await fixture(t)
  f.cookie(session('A', 'a1'))
  await f.refreshSession()
  const late = deferred()
  f.handle(url => url.endsWith('/session') ? response(session('A', 'a1')) : late.promise)
  const request = f.api.submitBooking({ venue: 'offline' })
  await new Promise(resolve => setImmediate(resolve))
  const post = f.calls.find(call => call.url.endsWith('/submit'))
  assert.equal(post.headers['X-CSRF-Token'], 'token-a1')
  assert.equal(post.headers['X-Session-Version'], 'a1')
  f.handle(() => response(session('A', 'a2')))
  await f.refreshSession()
  if (kind === 'resolve') late.resolve(response({ ok: true, state: 'ok' }, 200, 'a1'))
  else late.reject(new Error('late network failure'))
  await assert.rejects(request, { name: 'StaleIdentityError' })
  assert.equal(f.calls.filter(call => call.url.endsWith('/submit')).length, 1)
})

test('only AUTH_REQUIRED logs out; upstream 401 and unknown mutation are not retried', async t => {
  const f = await fixture(t)
  f.cookie(session('A', 'a1'))
  await f.refreshSession()
  f.handle(url => response(url.endsWith('/session') ? session('A', 'a1') : { ok: false, code: 'UPSTREAM_AUTH' }, url.endsWith('/session') ? 200 : 401, 'a1'))
  const upstream = await f.api.cancelApplication('test')
  assert.equal(upstream.httpStatus, 401)
  assert.equal(f.auth.authenticated, true)
  f.handle(url => response(url.endsWith('/session') ? session('A', 'a1') : { ok: false, code: 'AUTH_REQUIRED' }, url.endsWith('/session') ? 200 : 401, null))
  await assert.rejects(f.api.submitBooking({}))
  assert.equal(f.auth.authenticated, false)
  assert.match(f.auth.error, /重新登录/)
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 2)
})

test('cookie change discovered during preflight prevents sending old identity mutation; guests never fetch personal data', async t => {
  const f = await fixture(t)
  await f.refreshSession()
  await assert.rejects(f.api.fetchBookingMeta(), /先.*登录/)
  assert.ok(f.calls.every(call => call.url.endsWith('/session')))
  f.cookie(session('A', 'a1'))
  await f.refreshSession()
  f.cookie(session('B', 'b1'))
  await assert.rejects(f.api.submitBooking({}), { name: 'StaleIdentityError' })
  assert.equal(f.auth.user.account, 'B')
  assert.ok(!f.calls.some(call => call.method === 'POST'))
})

test('all personal GET/POST endpoints bind the preflight session version', async t => {
  const f = await fixture(t)
  f.cookie(session('Alice', 'alice1'))
  await f.refreshSession()
  f.handle(url => url.endsWith('/session')
    ? response(session('Alice', 'alice1'))
    : response({ ok: true, applications: [], quota: {}, preview: {} }, 200, 'alice1'))
  for (const call of [
    () => f.api.fetchBookingMeta(), () => f.api.fetchBookingQuota(), () => f.api.fetchApplications(),
    () => f.api.submitBooking({}), () => f.api.prepareBooking({}), () => f.api.cancelApplication('offline'),
  ]) assert.equal((await call()).ok, true)
  const business = f.calls.filter(call => !call.url.endsWith('/session'))
  assert.equal(business.length, 6)
  assert.ok(business.every(call => call.headers['X-Session-Version'] === 'alice1'))
  assert.ok(business.filter(call => call.method === 'POST').every(call => call.headers['X-CSRF-Token'] === 'token-alice1'))
  assert.ok(business.filter(call => !call.method).every(call => !call.headers['X-CSRF-Token']))
})

for (const scenario of ['server-409', 'wrong-header', 'missing-header', 'code-with-matching-header', 'upstream-401-wrong-header']) {
  test(`Alice preflight then Bob cookie: ${scenario} rejects private data and never retries GET/POST`, async t => {
    const f = await fixture(t)
    for (const method of ['GET', 'POST']) {
      f.handle(() => response(session('Alice', 'alice1')))
      await f.refreshSession()
      const refresh = deferred()
      let businessCalls = 0
      let statusCalls = 0
      let privateReads = 0
      const next = scenario === 'server-409' || scenario === 'code-with-matching-header'
        ? { ok: false, code: 'IDENTITY_CHANGED' }
        : { ok: true, applications: [{ title: 'Bob private' }], state: 'ok' }
      const status = scenario === 'server-409' ? 409 : scenario === 'upstream-401-wrong-header' ? 401 : 200
      const version = scenario === 'missing-header' ? null : scenario === 'code-with-matching-header' ? 'alice1' : 'bob1'
      f.handle((url, options) => {
        if (url.endsWith('/session')) {
          statusCalls++
          return statusCalls === 1 ? response(session('Alice', 'alice1')) : refresh.promise
        }
        // Cookie has become Bob after the Alice preflight, with no broadcast/focus yet.
        businessCalls++
        assert.equal(options.headers['X-Session-Version'], 'alice1')
        assert.equal(f.auth.user.account, 'Alice')
        const result = response(next, status, version)
        const read = result.json
        result.json = () => { privateReads++; return read() }
        return result
      })
      let presented = false
      const request = method === 'GET' ? f.api.fetchApplications() : f.api.submitBooking({})
      await assert.rejects(request.then(result => { presented = true; return result }), { name: 'StaleIdentityError' })
      assert.equal(presented, false)
      assert.equal(f.auth.authenticated, false)
      assert.equal(f.auth.user, null)
      assert.equal(f.csrf(), '')
      assert.equal(businessCalls, 1)
      assert.equal(statusCalls, 2) // Only auth refresh, not a business retry.
      if (status !== 401 && version !== 'alice1') assert.equal(privateReads, 0)
      refresh.resolve(response(session('Bob', 'bob1')))
      await f.refreshSession()
      assert.equal(f.auth.user.account, 'Bob')
      assert.equal(f.auth.sessionVersion, 'bob1')
      assert.equal(businessCalls, 1)
    }
  })
}

test('network blip during heartbeat keeps the login and never invalidates an in-flight submit', async t => {
  const f = await fixture(t)
  f.cookie(session('2024134022', 'v1'))
  await f.refreshSession()
  const generation = f.identityGeneration()
  assert.equal(f.auth.user.account, '2024134022')

  // 服务端根本没回答（断网）：身份只是「未知」，不能当成未登录。
  f.handle(() => { throw new TypeError('Failed to fetch') })
  await assert.rejects(f.refreshSession())
  assert.equal(f.auth.authenticated, true, '一次网络抖动不得踢出登录态')
  assert.equal(f.auth.user.account, '2024134022')
  assert.equal(f.auth.sessionVersion, 'v1')
  assert.equal(f.identityGeneration(), generation, 'generation 不得前进')
  assert.match(f.auth.error, /登录状态已保留/)

  // 提交已在途中时发生抖动：预检已通过、业务请求已发出，OA 如实返回成功，
  // 结果必须被采纳而不是被判为身份过期。
  const booking = deferred()
  f.handle(url => url.endsWith('/session')
    ? response(session('2024134022', 'v1'))
    : booking.promise)
  const inFlight = f.api.submitBooking({ date: '2026-12-16', slot: 1 })
  await new Promise(resolve => setImmediate(resolve))
  // 此刻业务请求已挂起；心跳撞上一次断网。
  f.handle(() => { throw new TypeError('Failed to fetch') })
  await assert.rejects(f.refreshSession())
  booking.resolve(response({ ok: true, state: 'ok', requestId: '9527' }, 200, 'v1'))
  assert.equal((await inFlight).state, 'ok', '抖动不得丢弃已经发出的预约结果')
  assert.equal(f.identityGeneration(), generation)

  // 网络恢复：身份原样保留，错误提示自动清除。
  f.handle(() => response(session('2024134022', 'v1')))
  await f.refreshSession()
  assert.equal(f.auth.authenticated, true)
  assert.equal(f.auth.error, '')
})

test('server-side rejection still clears identity so a truly dead session is never kept', async t => {
  const f = await fixture(t)
  f.cookie(session('2024134022', 'v1'))
  await f.refreshSession()
  const generation = f.identityGeneration()
  // 服务端明确回答「没有这个会话」：必须 fail closed。
  f.handle(() => response({ ok: false, code: 'AUTH_REQUIRED' }, 401))
  await assert.rejects(f.refreshSession())
  assert.equal(f.auth.authenticated, false)
  assert.equal(f.auth.user, null)
  assert.equal(f.csrf(), '')
  assert.ok(f.identityGeneration() > generation, '服务端否定身份时必须推进 generation')
  assert.match(f.auth.error, /重新检查或登录/)
})

test('a discarded in-flight write warns that OA may already have it, a read does not', async t => {
  const f = await fixture(t)
  f.cookie(session('2024134022', 'v1'))
  await f.refreshSession()
  assert.equal(f.auth.mutationWarning, '')

  // 写操作已发出，随后身份变化让结果被丢弃：必须留下「去 OA 核实」的警告，
  // 因为 OA 那边可能已经受理，而界面再也不会告诉用户结果。
  const booking = deferred()
  f.handle(url => url.endsWith('/session') ? response(session('2024134022', 'v1')) : booking.promise)
  const inFlight = f.api.submitBooking({ date: '2026-12-16', slot: 1 })
  await new Promise(resolve => setImmediate(resolve))
  f.handle(() => response(session('2024134022', 'v2')))
  await f.refreshSession()
  booking.resolve(response({ ok: true, state: 'ok', requestId: '9527' }, 200, 'v1'))
  await assert.rejects(inFlight, { name: 'StaleIdentityError' })
  assert.match(f.auth.mutationWarning, /请到 OA「我的请求」核实/)
  assert.match(f.auth.mutationWarning, /请勿直接重复提交/)

  // 下一次写操作拿到确定结果后，旧警告必须消失。
  f.handle(url => url.endsWith('/session') ? response(session('2024134022', 'v2')) : response({ ok: true, state: 'ok', requestId: '9528' }, 200, 'v2'))
  await f.api.submitBooking({ date: '2026-12-16', slot: 2 })
  assert.equal(f.auth.mutationWarning, '')

  // 只读请求被丢弃不算「结果未知的写操作」。
  const reads = deferred()
  f.handle(url => url.endsWith('/session') ? response(session('2024134022', 'v2')) : reads.promise)
  const read = f.api.fetchApplications()
  await new Promise(resolve => setImmediate(resolve))
  f.handle(() => response(session('2024134022', 'v3')))
  await f.refreshSession()
  reads.resolve(response({ ok: true, applications: [] }, 200, 'v2'))
  await assert.rejects(read, { name: 'StaleIdentityError' })
  assert.equal(f.auth.mutationWarning, '', 'GET 被丢弃不得冒充写操作告警')

  // 显式登出是新的用户动作，旧提示随之作废。
  f.handle(url => url.endsWith('/logout') ? response(session(null, 'v4')) : response(session('2024134022', 'v3')))
  await f.refreshSession()
  // 制造一次「已发出但结果被丢弃」的写操作警告。
  const stuck = deferred()
  f.handle(url => url.endsWith('/session') ? response(session('2024134022', 'v3')) : stuck.promise)
  const failed = f.api.submitBooking({ date: '2026-12-16', slot: 3 })
  await new Promise(resolve => setImmediate(resolve))
  f.handle(() => response(session('2024134022', 'v4')))
  await f.refreshSession()
  stuck.resolve(response({ ok: true, state: 'ok' }, 200, 'v3'))
  await assert.rejects(failed, { name: 'StaleIdentityError' })
  assert.notEqual(f.auth.mutationWarning, '')
  f.handle(url => url.endsWith('/logout') ? response(session(null, 'v5')) : response(session('2024134022', 'v4')))
  await f.logout()
  assert.equal(f.auth.mutationWarning, '', '显式登出后不再保留旧的操作告警')
})

test('malformed upstream 401 with missing version still clears identity, even if status refresh fails', async t => {
  const f = await fixture(t)
  f.cookie(session('Alice', 'alice1'))
  await f.refreshSession()
  let statusCalls = 0
  let businessCalls = 0
  f.handle(url => {
    if (url.endsWith('/session')) {
      statusCalls++
      if (statusCalls === 1) return response(session('Alice', 'alice1'))
      throw new Error('offline status')
    }
    businessCalls++
    return { ...response(null, 401), json: async () => { throw new SyntaxError('HTML instead of JSON') } }
  })
  await assert.rejects(f.api.fetchApplications(), { name: 'StaleIdentityError' })
  assert.equal(f.auth.authenticated, false)
  assert.equal(f.auth.user, null)
  assert.equal(f.csrf(), '')
  assert.equal(businessCalls, 1)
})

test('identity mismatch invalidates concurrent old auth status before refreshing the cookie identity', async t => {
  const f = await fixture(t)
  f.cookie(session('Alice', 'alice1'))
  await f.refreshSession()
  const business = deferred()
  f.handle(url => url.endsWith('/session') ? response(session('Alice', 'alice1')) : business.promise)
  const request = f.api.fetchBookingQuota()
  await new Promise(resolve => setImmediate(resolve))
  const oldStatus = deferred()
  f.handle(() => oldStatus.promise)
  const oldRefresh = f.refreshSession()
  f.handle(() => response(session('Bob', 'bob1')))
  business.resolve(response({ ok: false, code: 'IDENTITY_CHANGED' }, 409, 'bob1'))
  await assert.rejects(request, { name: 'StaleIdentityError' })
  await f.refreshSession()
  oldStatus.resolve(response(session('Alice', 'alice1')))
  await assert.rejects(oldRefresh, { name: 'StaleIdentityError' })
  assert.equal(f.auth.user.account, 'Bob')
})

test('dev auto login stays silent in production and adopts the session when offered', async t => {
  const f = await fixture(t)
  // 生产：dev-login 返回 404 → 静默放弃，不写错误、不标为已登录。
  f.handle(url => url.endsWith('/dev-login') ? response({ ok: false, code: 'NOT_FOUND' }, 404) : response(session(null, 'v1')))
  assert.equal(await f.devAutoLogin(), null)
  assert.equal(f.auth.authenticated, false)
  assert.equal(f.auth.error, '')

  // 开发：服务端给出会话 → 直接生效，前端不接触任何凭据。
  f.handle(url => url.endsWith('/dev-login')
    ? response(session('A', 'v2'))
    : response(url.endsWith('/session') ? session() : session()))
  const result = await f.devAutoLogin()
  assert.equal(result.authenticated, true)
  assert.equal(f.auth.authenticated, true)
  assert.equal(f.auth.user.account, 'A')
  // 请求体必须是空对象：凭据只在服务端环境变量里。
  const devCall = f.calls.find(c => String(c.url).endsWith('/dev-login'))
  assert.equal(devCall.body, '{}')
})

test('dev auto login never runs when already authenticated or after a failure', async t => {
  const f = await fixture(t)
  f.handle(url => url.endsWith('/dev-login') ? response({ ok: false, code: 'LOGIN_FAILED' }, 502) : response(session(null, 'v1')))
  assert.equal(await f.devAutoLogin(), null)
  assert.equal(f.auth.error, '', 'a failed auto login must not surface an error to the user')
  // 已登录时不发 dev-login 请求。
  f.cookie(session('A', 'v1'))
  f.handle(() => response(session('A', 'v1')))
  await f.refreshSession()
  assert.equal(f.auth.authenticated, true)
  const before = f.calls.length
  assert.equal(await f.devAutoLogin(), null)
  assert.equal(f.calls.length, before, 'no dev-login call once signed in')
})

test('a visible page heartbeats the session so reading the timetable does not expire it', async t => {
  const f = await fixture(t)
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const originalSetInterval = globalThis.setInterval
  const originalClearInterval = globalThis.clearInterval
  const listeners = new Map()
  let beat, cleared, hidden = false
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    location: { protocol: 'https:', hostname: 'offline.test' },
    localStorage: { removeItem() {} },
    addEventListener(name, callback) { listeners.set(name, callback) },
    removeEventListener(name) { listeners.delete(name) },
  } })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    get visibilityState() { return hidden ? 'hidden' : 'visible' },
  } })
  globalThis.setInterval = (fn, ms) => { beat = { fn, ms }; return 1 }
  globalThis.clearInterval = () => { cleared = true }
  const stop = f.startAuthSync()
  t.after(() => {
    stop()
    globalThis.setInterval = originalSetInterval
    globalThis.clearInterval = originalClearInterval
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else delete globalThis.window
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument)
    else delete globalThis.document
  })
  assert.ok(beat, 'the sync loop must arm a heartbeat')
  assert.equal(beat.ms, 10 * 60_000, 'interval must be well under the server idle window')
  // 等 startAuthSync 触发的首次 refresh 落定，否则 state.busy 会让心跳提前返回。
  await f.refreshSession()
  assert.equal(f.calls.filter(call => String(call.url).endsWith('/session')).length, 1, 'bootstrap shares one session request')
  assert.equal(f.calls.filter(call => String(call.url).endsWith('/dev-login')).length, 0, 'non-development builds never call dev-login')
  // 可见时心跳会真的打 session 接口。
  let calls = 0
  f.handle(() => { calls++; return response(session('A', 'v1')) })
  beat.fn()
  await f.refreshSession()
  assert.ok(calls >= 1, 'visible page refreshes the session')
  // 后台标签页不发请求。
  hidden = true
  const before = calls
  beat.fn()
  await new Promise(r => setTimeout(r, 0))
  assert.equal(calls, before, 'hidden tabs must not poll')
  stop()
  assert.equal(cleared, true, 'stopping sync clears the heartbeat')
})

test('focus and cross-tab notifications refresh identity without broadcasting secrets', async t => {
  const f = await fixture(t)
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const originalChannel = globalThis.BroadcastChannel
  const listeners = new Map()
  const messages = []
  let instance
  let removedKey
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    location: { protocol: 'https:', hostname: 'offline.test' },
    localStorage: { removeItem(key) { removedKey = key } },
    addEventListener(name, callback) { listeners.set(name, callback) },
    removeEventListener(name) { listeners.delete(name) },
  } })
  globalThis.BroadcastChannel = class {
    constructor() { instance = this }
    postMessage(value) { messages.push(value) }
    close() { this.closed = true }
  }
  const stop = f.startAuthSync()
  t.after(() => {
    stop()
    globalThis.BroadcastChannel = originalChannel
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else delete globalThis.window
  })
  await f.refreshSession()
  assert.equal(removedKey, 'gymbook.booking.form')
  f.handle(url => response(url.endsWith('/login') ? session('A', 'v1') : session()))
  await f.login('A', 'do-not-broadcast')
  assert.deepEqual(messages, ['identity-changed'])
  const generation = f.auth.generation
  f.cookie(session('A', 'v2'))
  f.handle(() => response(session('A', 'v2')))
  listeners.get('focus')()
  await f.refreshSession()
  assert.ok(f.auth.generation > generation)
  f.handle(() => response(session(null, 'v3')))
  instance.onmessage({ data: 'identity-changed' })
  await f.refreshSession()
  assert.equal(f.auth.authenticated, false)
  stop()
  assert.equal(instance.closed, true)
})

test('guest grid keeps public court details but disables personal booking; contacts start empty', async () => {
  const path = './components/VenueGrid.vue'
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const { descriptor } = parse(source)
  let code = compileScript(descriptor, { id: 'guest-test', inlineTemplate: true }).content
  code = code.replace(/from (['"])([^'"]+)\1/g, (_, quote, spec) => `from ${JSON.stringify(spec === 'vue' ? import.meta.resolve('vue') : new URL(/\.(js|mjs)$/.test(spec) ? spec : `${spec}.js`, new URL(path, import.meta.url)).href)}`)
  const { default: Grid } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
  const html = await renderToString(createSSRApp(Grid, {
    venue: { id: 'offline', name: '羽毛球场', availability: { '2026-11-06': { '11:00-12:00': ['一号'] } } },
    dates: ['2026-11-06'], slots: ['11:00-12:00'], now: { date: '2026-11-06', hm: '10:00' },
  }))
  assert.match(html, /选择有空闲场地的时段/)
  assert.match(source, /:disabled="!auth.authenticated/)
  assert.match(source, /空闲详情可公开查看/)
  assert.match(source, /owner: '', phone: ''/)
  assert.ok(!source.includes('localStorage'))
  const account = readFileSync(new URL('./components/AccountPanel.vue', import.meta.url), 'utf8')
  assert.match(account, /autocomplete="username"/)
  assert.match(account, /autocomplete="current-password"/)
  assert.match(account, /const request = login[\s\S]*?clearPassword\(\)/)
})

test('not-yet-open dates render every slot disabled, even when the court tree reports free courts', async () => {
  const path = './components/VenueGrid.vue'
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const { descriptor } = parse(source)
  let code = compileScript(descriptor, { id: 'locked-test', inlineTemplate: true }).content
  code = code.replace(/from (['"])([^'"]+)\1/g, (_, quote, spec) => `from ${JSON.stringify(spec === 'vue' ? import.meta.resolve('vue') : new URL(/\.(js|mjs)$/.test(spec) ? spec : `${spec}.js`, new URL(path, import.meta.url)).href)}`)
  const { default: Grid } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
  // 01:00 时「后天」尚未开放（12:00 之后才放号），但快照里三个日期都报告有 1 片空闲场地。
  const dates = ['2026-11-06', '2026-11-07', '2026-11-08']
  const free = { '11:00-12:00': ['一号场地'] }
  const html = await renderToString(createSSRApp(Grid, {
    venue: { id: '63_6', name: '室内羽毛球场', availability: Object.fromEntries(dates.map(date => [date, { ...free }])) },
    dates, slots: ['11:00-12:00'], now: { date: '2026-11-06', hm: '01:00' },
  }))
  const cells = html.split('<td>').slice(1).map(cell => cell.split('</td>')[0])
  assert.equal(cells.length, 3)
  assert.doesNotMatch(cells[0], /disabled/, '今天可预约，必须可点')
  assert.doesNotMatch(cells[1], /disabled/, '明天可预约，必须可点')
  assert.match(cells[2], /disabled/, '未开放日期必须不可点击')
  assert.match(cells[2], /未开放/)
  assert.match(cells[0], /1 场可约/)
  // 业务层不能只依赖按钮 disabled：pick() 自己也要拦住未开放日期。
  assert.match(source, /if \(!datePolicy\(date\)\.allowed \|\| state\(date, slot\)\.kind !== 'free'\)/)
})

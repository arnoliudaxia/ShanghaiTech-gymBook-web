import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createApp } from '../src/app.js'
import { createLoginAudit } from '../src/login-audit.js'
import { createDevAutoLogin } from '../src/dev-auto-login.js'
import { trustedOrigins } from '../src/auth-routes.js'
import { availabilityDto } from '../src/public-dto.js'

const origin = 'http://localhost:5173'
async function fixture(t, options = {}) {
  let clock = 1000, calls = 0, disposed = 0, providerCalls = 0
  const guards = [], history = new Map()
  const factory = async ({ username, password, assertActive }) => {
    calls++; guards.push(assertActive)
    assert.equal(password, 'secret')
    if (options.factory) return options.factory({ username, assertActive })
    if (username === 'fail') throw new Error('secret credentials and upstream URL')
    const records = history.get(username) || []; history.set(username, records)
    return { account: username, booking: { quotaOf: () => { providerCalls++; return { used: false, account: username } }, listBookings: () => { providerCalls++; return records } }, listApplicationsForDisplay: async () => { providerCalls++; assertActive(); if (username === 'upstream') throw Object.assign(new Error('secret'), { status: 401 }); return [{ id: username }] }, listPendingApplications: async () => [], dispose: () => { disposed++ } }
  }
  const app = createApp({ collector: { snapshot: () => ({ status: 'error', error: 'PASSWORD=secret', session: 'secret', progress: { done: 1, total: 2 }, data: { dates: [], slots: [], venues: [], raw: 'secret' } }), scheduleOf: () => [{ expression: '* * * * *', command: 'secret', nextRunAt: null }] }, createPersonalContext: factory, sessionOptions: { now: () => clock, idleMs: 1000, absoluteMs: 5000 }, audit: options.audit, ...options.appConfig })
  const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r))
  t.after(() => { app.locals.browserSessions.close(); server.closeAllConnections(); server.close() })
  const url = `http://127.0.0.1:${server.address().port}`
  const versions = new Map()
  async function request(path, { cookie, csrf, version = versions.get(cookie), method = 'GET', body, headers = {}, sendOrigin = true } = {}) {
    const res = await fetch(url + path, { method, headers: { ...(sendOrigin ? { Origin: origin } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { 'X-CSRF-Token': csrf } : {}), ...(version ? { 'X-Session-Version': version } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
    const result = { status: res.status, body: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0], headers: res.headers }
    if (result.cookie && result.body.sessionVersion) versions.set(result.cookie, result.body.sessionVersion)
    return result
  }
  const session = () => request('/api/auth/session')
  const login = (s, username = 'A') => request('/api/auth/login', { cookie: s.cookie, csrf: s.body.csrfToken, method: 'POST', body: { username, password: 'secret' } })
  return { request, session, login, calls: () => calls, providerCalls: () => providerCalls, disposed: () => disposed, guards, tick: n => { clock += n } }
}

test('auth lifecycle, rotation, account isolation, logout guards and private DTOs', async t => {
  const f = await fixture(t)
  for (const path of ['/api/booking/meta', '/api/booking/quota', '/api/applications', '/api/booking/prepare', '/api/booking/submit', '/api/applications/1/cancel']) {
    const r = await f.request(path, { method: path.includes('prepare') || path.includes('submit') || path.includes('cancel') ? 'POST' : 'GET', body: path.includes('prepare') || path.includes('submit') || path.includes('cancel') ? {} : undefined })
    assert.equal(r.status, 401); assert.equal(r.body.code, 'AUTH_REQUIRED')
  }
  assert.equal(f.calls(), 0)
  const pre = await f.session(); assert.equal(pre.body.authenticated, false)
  const setCookie = pre.headers.get('set-cookie')
  assert.match(setCookie, /HttpOnly/); assert.match(setCookie, /SameSite=Lax/)
  // 持久 cookie：关浏览器不再强制重新登录。仍必须是 host-only，绝不写 Domain。
  assert.match(setCookie, /Max-Age=\d+/, 'login survives a browser restart')
  assert.match(setCookie, /Expires=/)
  assert.doesNotMatch(setCookie, /Domain=/i, 'cookie stays host-only')
  const a = await f.login(pre)
  assert.equal(a.body.user.account, 'A'); assert.notEqual(a.cookie, pre.cookie); assert.notEqual(a.body.sessionVersion, pre.body.sessionVersion)
  assert.doesNotThrow(f.guards[0])
  assert.equal((await f.request('/api/booking/quota', { cookie: pre.cookie })).status, 401)
  const b = await f.login(await f.session(), 'B')
  assert.equal((await f.request('/api/applications', { cookie: a.cookie })).body.applications[0].id, 'A')
  assert.equal((await f.request('/api/applications', { cookie: b.cookie })).body.applications[0].id, 'B')
  const logout = await f.request('/api/auth/logout', { method: 'POST', cookie: a.cookie, csrf: a.body.csrfToken, body: {} })
  assert.equal(logout.body.authenticated, false); assert.throws(f.guards[0]); assert.equal(f.disposed(), 1)
  assert.equal((await f.request('/api/applications', { cookie: b.cookie })).status, 200)
  for (const path of ['/api/health', '/api/availability', '/api/schedule']) {
    const r = await f.request(path); assert.doesNotMatch(JSON.stringify(r.body), /secret|PASSWORD|command|session/); assert.equal(r.headers.get('cache-control'), 'no-store'); assert.equal(r.headers.get('access-control-allow-origin'), null)
  }
  const meta = await f.request('/api/booking/meta', { cookie: b.cookie }); assert.equal(meta.body.defaults.owner, ''); assert.equal(meta.body.defaults.phone, '')
})

test('CSRF, exact origins, fetch metadata, malformed/oversized JSON', async t => {
  const f = await fixture(t); const s = await f.session()
  for (const headers of [{ Origin: 'http://localhost:5173.evil.test' }, { Origin: 'null' }, { Origin: 'https://evil.test', Host: 'evil.test' }, { Origin: origin, 'X-CSRF-Token': 'wrong' }]) {
    assert.equal((await f.request('/api/auth/login', { method: 'POST', cookie: s.cookie, body: { username: 'A', password: 'secret' }, headers })).status, 403)
  }
  assert.equal((await f.request('/api/auth/login', { method: 'POST', cookie: s.cookie, csrf: s.body.csrfToken, body: {}, sendOrigin: false })).status, 403)
  assert.equal((await f.request('/api/auth/session', { headers: { Origin: 'https://evil.test' } })).status, 403)
  assert.equal((await f.request('/api/auth/session', { sendOrigin: false, headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403)
  assert.equal((await f.request('/api/auth/login', { method: 'POST', body: { big: 'x'.repeat(20_000) } })).status, 413)
  assert.equal(f.calls(), 0)
})

test('TTL disposes context, upstream 401 does not log out browser', async t => {
  const f = await fixture(t); const a = await f.login(await f.session(), 'upstream')
  assert.equal((await f.request('/api/applications', { cookie: a.cookie })).status, 502)
  assert.equal((await f.request('/api/auth/session', { cookie: a.cookie })).body.authenticated, true)
  f.tick(1001)
  assert.equal((await f.request('/api/booking/quota', { cookie: a.cookie })).status, 401)
  assert.equal(f.disposed(), 1); assert.throws(f.guards[0])
})

test('logout during pending login cannot resurrect session; same-session concurrent login refused', async t => {
  let resolve, started
  const ready = new Promise(r => { started = r })
  let disposed = 0
  const f = await fixture(t, { factory: async ({ username }) => { started(); return new Promise(r => { resolve = () => r({ account: username, dispose: () => disposed++ }) }) } })
  const s = await f.session(); const pending = f.login(s); await ready
  // 同一会话在上一次登录未结束前不能再发一次登录（loginPending 保护，仍返回 429）。
  const again = await f.login(s)
  assert.equal(again.status, 429)
  assert.equal(again.body.code, 'LOGIN_IN_PROGRESS')
  await f.request('/api/auth/logout', { method: 'POST', cookie: s.cookie, csrf: s.body.csrfToken, body: {} })
  resolve(); assert.equal((await pending).status, 401); assert.equal(disposed, 1)
  assert.equal((await f.request('/api/auth/session', { cookie: s.cookie })).body.authenticated, false)
})

test('captcha login failure gives an actionable manual-login response', async t => {
  const f = await fixture(t, { factory: async () => { throw Object.assign(new Error('captcha details'), { code: 'CAPTCHA_REQUIRED' }) } })
  const r = await f.login(await f.session(), 'captcha')
  assert.equal(r.status, 409)
  assert.equal(r.body.code, 'CAPTCHA_REQUIRED')
  assert.match(r.body.message, /验证码.*手动登录/)
  assert.doesNotMatch(JSON.stringify(r.body), /captcha details/)
})

test('no server-side login rate limit: repeated failures keep reaching upstream, errors stay sanitized', async t => {
  const f = await fixture(t)
  // 失败多次都应当继续请求上游（限频交给 CAS 自己），且响应不泄露上游错误文本。
  for (let i = 0; i < 6; i++) {
    const r = await f.login(await f.session(), 'fail')
    assert.equal(r.status, 502)
    assert.doesNotMatch(JSON.stringify(r.body), /secret|credentials|URL/)
  }
  assert.equal(f.calls(), 6, '每次登录尝试都必须真正到达上游，不再被本地限流拦下')
  // 不同账号之间不会互相影响，成功登录也不会因为次数累积被拒。
  for (const name of ['A', 'B', 'C', 'D', 'E', 'F', 'G']) {
    assert.equal((await f.login(await f.session(), name)).status, 200)
  }
})

test('replacement revokes old guard and concurrent same-cookie login cannot rotate twice', async t => {
  const f = await fixture(t)
  const a = await f.login(await f.session(), 'A')
  const b = await f.login(a, 'B')
  assert.equal(b.status, 200); assert.throws(f.guards[0]); assert.doesNotThrow(f.guards[1]); assert.equal(f.disposed(), 1)
  const results = await Promise.all([f.login(b, 'C'), f.login(b, 'D')])
  assert.equal(results.filter(r => r.status === 200).length, 1)
  assert.equal(results.filter(r => [403, 429].includes(r.status)).length, 1)
  assert.throws(f.guards[1]); assert.doesNotThrow(f.guards[2])
})

test('absolute TTL expires even with activity', async t => {
  const f = await fixture(t); const a = await f.login(await f.session())
  for (let i = 0; i < 6; i++) { f.tick(800); assert.equal((await f.request('/api/auth/session', { cookie: a.cookie })).body.authenticated, true) }
  f.tick(201)
  assert.equal((await f.request('/api/auth/session', { cookie: a.cookie })).body.authenticated, false)
  assert.throws(f.guards[0]); assert.equal(f.disposed(), 1)
})

test('prepare does not expose OA tokens/payload; submit records a late success without retry', async t => {
  let complete, sent
  const started = new Promise(r => { sent = r })
  let records = 0, submits = 0
  const f = await fixture(t, { factory: async ({ username }) => ({ account: username, booking: {
    quotaOf: () => ({ used: false }),
    prepareBooking: async () => ({ overrides: { field32340: '4', field31901: '2026-01-01', field31902: '1', field31883: '1', secret: 'secret' }, payload: { token: 'secret' }, submitUrl: 'secret' }),
    submitBooking: async () => { submits++; sent(); return new Promise(r => { complete = () => r({ ok: true, state: 'ok', requestId: '12' }) }) },
    recordBooking: () => { records++ },
  } }) })
  const s = await f.login(await f.session())
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  const options = { method: 'POST', cookie: s.cookie, csrf: s.body.csrfToken, body: { date, owner: 'test', phone: '123', venue: '羽毛球场', slot: '1' } }
  const prepared = await f.request('/api/booking/prepare', options)
  assert.equal(prepared.status, 200); assert.doesNotMatch(JSON.stringify(prepared.body), /secret|payload|submitUrl|token/)
  const pending = f.request('/api/booking/submit', options); await started
  await f.request('/api/auth/logout', { method: 'POST', cookie: s.cookie, csrf: s.body.csrfToken, body: {} })
  complete(); assert.equal((await pending).body.code, 'AUTH_REQUIRED'); assert.equal(records, 1); assert.equal(submits, 1)
})

test('production auth accepts internal HTTP without forwarding headers and retains Secure cookies and auth guards', async t => {
  const f = await fixture(t, { appConfig: { production: true, allowedOrigins: ['https://gym.example'] } })
  const session = await f.request('/api/auth/session', { sendOrigin: false })
  assert.equal(session.status, 200)
  assert.match(session.headers.get('set-cookie'), /; Secure/)
  assert.equal((await f.request('/api/booking/meta', { sendOrigin: false, cookie: session.cookie })).body.code, 'AUTH_REQUIRED')
  const login = { method: 'POST', cookie: session.cookie, body: { username: 'A', password: 'secret' } }
  const trusted = { Origin: 'https://gym.example' }
  assert.equal((await f.request('/api/auth/login', { ...login, headers: trusted })).body.code, 'CSRF_REJECTED')
  const csrf = session.body.csrfToken
  assert.equal((await f.request('/api/auth/login', { ...login, csrf, headers: { Origin: 'https://other.example' } })).body.code, 'CSRF_REJECTED')
  assert.equal(f.calls(), 0)
  const result = await f.request('/api/auth/login', { ...login, csrf, headers: trusted })
  assert.equal(result.status, 200)
  assert.match(result.headers.get('set-cookie'), /; Secure/)
  assert.equal((await f.request('/api/booking/meta', { headers: trusted, cookie: result.cookie })).status, 200)
})

test('session capacity preserves authenticated users and pending logins', async t => {
  const f = await fixture(t, { appConfig: { sessionOptions: { maxSessions: 1 } } })
  const pre = await f.session(); const replacementPre = await f.session()
  assert.equal((await f.login(pre)).status, 403)
  const a = await f.login(replacementPre)
  assert.equal(a.status, 200)
  assert.equal((await f.session()).status, 503)
  assert.equal((await f.request('/api/applications', { cookie: a.cookie })).status, 200)
  const b = await f.login(a, 'B'); assert.equal(b.status, 200)
  assert.throws(f.guards[0]); assert.doesNotThrow(f.guards[1])
})

test('pre-session flooding cannot evict a pending login at capacity', async t => {
  let complete, started
  const ready = new Promise(r => { started = r })
  const f = await fixture(t, { appConfig: { sessionOptions: { maxSessions: 1 } }, factory: async () => { started(); return new Promise(r => { complete = () => r({ account: 'A' }) }) } })
  const s = await f.session(); const pending = f.login(s); await ready
  assert.equal((await f.session()).status, 503)
  complete(); assert.equal((await pending).status, 200)
})

test('late login Set-Cookie cannot restore auth after logout through a stale-cookie anonymous branch', async t => {
  const f = await fixture(t)
  const s1 = await f.session()
  const lateS2 = await f.login(s1, 'A') // Server committed; browser delivery intentionally held.
  const s3 = await f.request('/api/auth/session', { cookie: s1.cookie })
  assert.equal(s3.body.authenticated, false); assert.notEqual(s3.cookie, lateS2.cookie)
  assert.equal((await f.request('/api/applications', { cookie: s1.cookie })).body.code, 'AUTH_REQUIRED')
  const stable = await f.request('/api/auth/session', { cookie: lateS2.cookie })
  assert.equal(stable.body.authenticated, true); assert.equal(stable.cookie, undefined)
  assert.equal(stable.body.sessionVersion, lateS2.body.sessionVersion)
  const s4 = await f.request('/api/auth/logout', { method: 'POST', cookie: s3.cookie, csrf: s3.body.csrfToken, body: {} })
  assert.equal(s4.body.authenticated, false); assert.throws(f.guards[0]); assert.equal(f.disposed(), 1)
  // Apply the delayed Set-Cookie after logout's response has already arrived.
  assert.equal((await f.request('/api/applications', { cookie: lateS2.cookie })).body.code, 'AUTH_REQUIRED')
  assert.equal((await f.request('/api/auth/session', { cookie: lateS2.cookie })).body.authenticated, false)
  assert.equal(f.providerCalls(), 0)
})

test('account switch on anonymous lineage branch invalidates older auth cookies', async t => {
  const f = await fixture(t)
  const root = await f.session(); const lateAlice = await f.login(root, 'Alice')
  const anonymous = await f.request('/api/auth/session', { cookie: root.cookie })
  const bob = await f.login(anonymous, 'Bob')
  assert.equal(bob.body.user.account, 'Bob'); assert.throws(f.guards[0]); assert.doesNotThrow(f.guards[1])
  assert.equal((await f.request('/api/applications', { cookie: lateAlice.cookie })).body.code, 'AUTH_REQUIRED')
  assert.equal((await f.request('/api/auth/session', { cookie: lateAlice.cookie })).body.authenticated, false)
  assert.equal((await f.request('/api/applications', { cookie: bob.cookie })).body.applications[0].id, 'Bob')
})

test('all personal requests require matching identity version before any provider or mutation', async t => {
  const f = await fixture(t)
  const alice = await f.login(await f.session(), 'Alice')
  const bob = await f.login(alice, 'Bob')
  for (const path of ['/api/booking/meta', '/api/booking/quota', '/api/applications', '/api/booking/prepare', '/api/booking/submit', '/api/applications/1/cancel']) {
    const write = /prepare|submit|cancel/.test(path)
    for (const version of [null, 'wrong', alice.body.sessionVersion]) {
      const r = await f.request(path, { cookie: bob.cookie, version, csrf: bob.body.csrfToken, method: write ? 'POST' : 'GET', body: write ? { confirm: true } : undefined })
      assert.equal(r.status, 409); assert.equal(r.body.code, 'IDENTITY_CHANGED')
      assert.equal(r.headers.get('x-session-version'), bob.body.sessionVersion)
    }
    const unauth = await f.request(path, { cookie: alice.cookie, version: bob.body.sessionVersion, method: write ? 'POST' : 'GET', body: write ? {} : undefined })
    assert.equal(unauth.status, 401); assert.equal(unauth.body.code, 'AUTH_REQUIRED')
  }
  assert.equal(f.providerCalls(), 0)
  const ok = await f.request('/api/applications', { cookie: bob.cookie, version: bob.body.sessionVersion })
  assert.equal(ok.status, 200); assert.equal(ok.headers.get('x-session-version'), bob.body.sessionVersion)
  // Auth endpoints deliberately do not require this header.
  assert.equal((await f.request('/api/auth/session', { cookie: bob.cookie, version: null })).body.authenticated, true)
})

test('family absolute TTL is not extended by anonymous recovery or account rotation', async t => {
  const f = await fixture(t)
  const root = await f.session(); const alice = await f.login(root, 'Alice')
  for (let i = 0; i < 5; i++) { f.tick(900); assert.equal((await f.request('/api/auth/session', { cookie: alice.cookie })).body.authenticated, true) }
  const branch = await f.request('/api/auth/session', { cookie: root.cookie })
  const bob = await f.login(branch, 'Bob'); assert.equal(bob.status, 200)
  f.tick(501)
  assert.equal((await f.request('/api/auth/session', { cookie: bob.cookie })).body.authenticated, false)
  assert.throws(f.guards[1])
  assert.equal((await f.request('/api/auth/session', { cookie: root.cookie })).body.authenticated, false)
})

test('bounded tombstone pressure fails closed and never leaves an unfenceable auth descendant', async t => {
  const f = await fixture(t, { appConfig: { sessionOptions: { maxSessions: 5, maxTombstones: 1 } } })
  const root = await f.session(); const a = await f.login(root)
  const branch = await f.request('/api/auth/session', { cookie: root.cookie })
  // Another revoked lineage fills the one-entry budget. Forgetting the first
  // family must revoke both its authenticated and anonymous descendants.
  const other = await f.session(); await f.login(other, 'B')
  assert.throws(f.guards[0]); assert.equal((await f.request('/api/applications', { cookie: a.cookie })).status, 401)
  assert.equal((await f.request('/api/auth/session', { cookie: branch.cookie })).body.authenticated, false)
})

test('every response carries clickjacking, sniffing and referrer headers', async t => {
  const f = await fixture(t)
  // 撤销申请会删掉 OA 流程：任何页面都不得把本站嵌进 iframe 诱导点击。
  for (const path of ['/api/health', '/api/availability', '/api/schedule', '/api/auth/session', '/api/booking/quota', '/api/nope']) {
    const r = await f.request(path)
    assert.equal(r.headers.get('x-frame-options'), 'DENY', `${path} must refuse framing`)
    assert.equal(r.headers.get('content-security-policy'), "frame-ancestors 'none'")
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(r.headers.get('referrer-policy'), 'strict-origin-when-cross-origin')
    assert.equal(r.headers.get('x-powered-by'), null)
  }
  // 失败路径同样要带头，否则错误页仍可被嵌套。
  const logged = await f.login(await f.session(), 'A')
  const rejected = await f.request('/api/auth/logout', { method: 'POST', body: {} })
  assert.equal(rejected.status, 403)
  assert.equal(rejected.headers.get('x-frame-options'), 'DENY')
  assert.equal((await f.request('/api/booking/quota', { cookie: logged.cookie })).headers.get('x-frame-options'), 'DENY')
})

test('public DTO preserves five venue categories, counts, placeholders and timestamps', () => {
  const names = ['羽毛球场', '乒乓球场', '网球场', '匹克球场', '排球场']
  const dto = availabilityDto({ status: 'ready', startedAt: 1234, finishedAt: '2026-11-05T00:00:00.000Z', data: { dates: ['2026-11-05'], slots: ['11:00-12:00'], skipped: ['游泳馆'], venues: [...names.map((name, i) => ({ id: i, name, cat: String(i), isParent: true, children: i + 1, availability: { '2026-11-05': { '11:00-12:00': ['一号场地'] } }, raw: 'secret' })), { id: 'placeholder', name: '整体场馆', uncollected: true, isParent: false, children: 0 }] } })
  assert.deepEqual(dto.data.skipped, ['游泳馆']); assert.equal(dto.startedAt, 1234); assert.equal(dto.finishedAt, '2026-11-05T00:00:00.000Z')
  assert.deepEqual(dto.data.venues.slice(0, 5).map(v => v.name), names)
  assert.deepEqual(dto.data.venues.slice(0, 5).map(v => v.children), [1, 2, 3, 4, 5])
  assert.ok(dto.data.venues.slice(0, 5).every(v => v.isParent && typeof v.cat === 'string'))
  assert.equal(dto.data.venues[5].uncollected, true); assert.equal(dto.data.venues[5].isParent, false)
  assert.doesNotMatch(JSON.stringify(dto), /secret|raw/)
})

test('origin configuration rejects remote HTTP and requires explicit production origins', () => {
  assert.throws(() => trustedOrigins({ production: true }), /ALLOWED_ORIGINS/)
  for (const value of ['http://example.com', 'https://example.com/path', 'http://localhost:8787/']) assert.throws(() => trustedOrigins({ allowedOrigins: value }))
  assert.equal(trustedOrigins({ allowedOrigins: 'https://example.com', production: true }).has('https://example.com'), true)
})

test('HTTP dependency graph never imports env collector/service or booking singleton', () => {
  const seen = new Set()
  function visit(url) {
    if (seen.has(url.href)) return
    seen.add(url.href)
    assert.doesNotMatch(url.pathname, /\/(env|service|booking|personal-context)\.js$/)
    const source = fs.readFileSync(url, 'utf8')
    for (const match of source.matchAll(/(?:from\s*|import\s*)['"]([^'"]+)['"]/g)) if (match[1].startsWith('.')) visit(new URL(match[1], url))
  }
  visit(new URL('../src/app.js', import.meta.url))
})

test('login audit logs one sanitized line per attempt and never leaks credentials', async t => {
  const lines = []
  const f = await fixture(t, { audit: createLoginAudit({ sink: line => lines.push(line), clock: () => new Date('2026-12-14T05:00:00.000Z') }) })
  const parse = line => JSON.parse(line.replace(/^\[auth\] /, ''))
  const last = () => parse(lines.at(-1))

  // 成功登录：恰好一条 success，含账号指纹、IP、耗时，不含任何明文凭据。
  const ok = await f.login(await f.session(), 'A')
  assert.equal(ok.status, 200)
  assert.equal(lines.length, 1)
  const success = last()
  assert.equal(success.event, 'auth.login')
  assert.equal(success.result, 'success')
  assert.equal(success.at, '2026-12-14T05:00:00.000Z')
  assert.match(success.account, /^[0-9a-f]{10}$/, '账号只以不可逆指纹出现')
  assert.ok(Number.isInteger(success.ms) && success.ms >= 0)
  assert.ok(success.ip, '登录尝试记录客户端地址')
  for (const secret of ['secret', 'gymbook_session', 'password', 'csrf', '"A"', '127.0.0.1:']) {
    assert.ok(!lines[0].includes(secret), `审计行不得包含 ${secret}`)
  }

  // 上游失败：只记稳定分类码，不记上游错误原文。
  assert.equal((await f.login(await f.session(), 'fail')).status, 502)
  const failure = last()
  assert.equal(failure.result, 'failed')
  assert.doesNotMatch(JSON.stringify(failure), /credentials|URL/)
  assert.equal(lines.length, 2)

  // 同一账号的指纹稳定，不同账号不同。
  const first = await f.login(await f.session(), 'B')
  assert.equal(first.status, 200)
  assert.notEqual(last().account, success.account, '不同账号得到不同指纹')

  // 没有本地限流后，再次失败仍是一次 failed，且每次尝试恰好一条审计。
  const second = await f.login(await f.session(), 'fail')
  assert.equal(second.status, 502)
  assert.equal(last().result, 'failed')
  assert.equal(lines.length, 4)
})

test('prepare conflict resolves the snapshot venue by venueId, not by the OA venue type name', async t => {
  // 快照里的展示名是「室内羽毛球场」，而 body.venue 是 OA 场馆类型名「羽毛球场」。
  // 二者对不上，旧实现按 name 匹配会让这两个场馆的 conflict 永远为 null。
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  const venues = [
    { id: '63_6', name: '室内羽毛球场', availability: { [date]: { '11:00-12:00': ['羽毛球场地1号', '羽毛球场地2号'] } } },
    { id: '63_7', name: '室内乒乓球场', availability: { [date]: { '11:00-12:00': ['乒乓球场地1号'] } } },
    { id: '63_8', name: '网球场', availability: { [date]: { '11:00-12:00': [] } } },
  ]
  const f = await fixture(t, {
    appConfig: { }, // 快照由下面的 collector 覆盖
  })
  // 覆盖 collector 需要重建 app：直接用 createApp 构造一个带快照的实例
  const { createApp: make } = await import('../src/app.js')
  const app = make({
    collector: { snapshot: () => ({ status: 'ready', data: { dates: [date], slots: ['11:00-12:00'], venues, skipped: [], generatedAt: new Date().toISOString() } }), scheduleOf: () => [] },
    createPersonalContext: async ({ username }) => ({ account: username, booking: {
      quotaOf: () => ({ used: false }),
      prepareBooking: () => ({ overrides: { field32340: '4', field31901: date, field31902: '1', field31883: '63_13' }, payload: {} }),
      listBookings: () => [],
    } }),
    sessionOptions: { now: () => 1000, idleMs: 1000, absoluteMs: 5000 },
    audit: createLoginAudit({ sink: () => {} }),
  })
  const server = app.listen(0, '127.0.0.1')
  await new Promise(r => server.once('listening', r))
  t.after(() => { app.locals.browserSessions.close(); server.closeAllConnections(); server.close() })
  const base = `http://127.0.0.1:${server.address().port}`
  const session = async () => {
    const res = await fetch(base + '/api/auth/session', { headers: { Origin: origin } })
    const cookie = res.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
    return { cookie, body: await res.json() }
  }
  const s = await session()
  const login = await fetch(base + '/api/auth/login', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': s.body.csrfToken, Cookie: s.cookie }, body: JSON.stringify({ username: 'A', password: 'secret' }) })
  const logged = await login.json()
  const cookie = login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
  const prepare = venueId => fetch(base + '/api/booking/prepare', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': logged.csrfToken, Cookie: cookie, 'X-Session-Version': logged.sessionVersion },
    body: JSON.stringify({ venue: '羽毛球场', date, slot: '1', siteId: '63_13', venueId, people: 1, personType: '学生', thirdParty: '无', owner: 'x', phone: '1' }),
  }).then(r => r.json())
  // 羽毛球：venueId 能匹配上，conflict 给出真实空闲场地
  const badminton = await prepare('63_6')
  assert.deepEqual(badminton.conflict, { available: ['羽毛球场地1号', '羽毛球场地2号'], ok: true })
  // 乒乓球（展示名与类型名都不同）：同样能匹配
  const pingpong = await prepare('63_7')
  assert.deepEqual(pingpong.conflict, { available: ['乒乓球场地1号'], ok: true })
  // 约满：数组为空但仍是「有信息」的状态
  const full = await prepare('63_8')
  assert.deepEqual(full.conflict, { available: [], ok: false })
  // 未知 venueId：保持 null 而不是猜一个
  const unknown = await prepare('does-not-exist')
  assert.deepEqual(unknown.conflict, { available: null, ok: null })
})

test('captcha and invalid payloads are audited with distinct results', async t => {
  const lines = []
  const f = await fixture(t, {
    audit: createLoginAudit({ sink: line => lines.push(line) }),
    factory: async () => { throw Object.assign(new Error('captcha details'), { code: 'CAPTCHA_REQUIRED' }) },
  })
  const parse = line => JSON.parse(line.replace(/^\[auth\] /, ''))
  const session = await f.session()
  assert.equal((await f.login(session, 'captcha')).status, 409)
  assert.equal(parse(lines.at(-1)).result, 'captcha_required')
  assert.ok(!lines.at(-1).includes('captcha details'), '上游错误原文不得进入日志')

  const invalid = await f.request('/api/auth/login', { cookie: session.cookie, csrf: session.body.csrfToken, method: 'POST', body: { username: '', password: '' } })
  assert.equal(invalid.status, 400)
  assert.equal(parse(lines.at(-1)).result, 'invalid_request')
  assert.equal(lines.length, 2)
})

test('dev auto login creates a real session in development but 404s in production', async t => {
  // 开发环境：自动登录必须走与手动登录完全相同的会话创建路径。
  const lines = []
  const dev = await fixture(t, {
    audit: createLoginAudit({ sink: line => lines.push(line) }),
    appConfig: { devAutoLogin: createDevAutoLogin({ env: { MYUSERNAME: 'A', PASSWORD: 'secret' }, enabled: true }) },
  })
  const pre = await dev.session()
  const r = await dev.request('/api/auth/dev-login', { method: 'POST', cookie: pre.cookie, csrf: pre.body.csrfToken, body: {} })
  assert.equal(r.status, 200)
  assert.equal(r.body.authenticated, true)
  assert.equal(r.body.user.account, 'A')
  assert.notEqual(r.cookie, pre.cookie, 'auto login rotates the session like a manual login')
  assert.equal(JSON.parse(lines.at(-1).replace(/^\[auth\] /, '')).result, 'dev_auto')
  // 会话真的可用：受保护接口应当放行。
  assert.equal((await dev.request('/api/booking/quota', { cookie: r.cookie })).status, 200)

  // 生产环境：同一份环境变量配置也不得开启，端点等同于不存在。
  const prod = await fixture(t, {
    appConfig: {
      production: true,
      allowedOrigins: 'https://gym.example.com',
      devAutoLogin: createDevAutoLogin({ env: { MYUSERNAME: 'A', PASSWORD: 'secret' }, production: true, enabled: true }),
    },
  })
  const prodPre = await prod.request('/api/auth/session', { sendOrigin: false })
  const denied = await prod.request('/api/auth/dev-login', {
    method: 'POST', cookie: prodPre.cookie, csrf: prodPre.body.csrfToken, body: {},
    headers: { Origin: 'https://gym.example.com' },
  })
  assert.equal(denied.status, 404)
  assert.equal(denied.body.code, 'NOT_FOUND')
  assert.equal(denied.cookie ?? null, null, 'production must not issue a session cookie')
  assert.equal(prod.calls(), 0, 'production must not even attempt an upstream login')
})

test('dev auto login still requires CSRF and a trusted origin', async t => {
  const f = await fixture(t, {
    appConfig: { devAutoLogin: createDevAutoLogin({ env: { MYUSERNAME: 'A', PASSWORD: 'secret' }, enabled: true }) },
  })
  const pre = await f.session()
  // 缺 CSRF → 403；跨站 Origin → 403；两者都不得触发自动登录。
  assert.equal((await f.request('/api/auth/dev-login', { method: 'POST', cookie: pre.cookie, body: {} })).status, 403)
  assert.equal((await f.request('/api/auth/dev-login', { method: 'POST', cookie: pre.cookie, csrf: pre.body.csrfToken, body: {}, headers: { Origin: 'http://evil.example' } })).status, 403)
  assert.equal(f.calls(), 0)
  // 没有启用自动登录时，即使带齐条件也是 404。
  const off = await fixture(t)
  const offPre = await off.session()
  const missing = await off.request('/api/auth/dev-login', { method: 'POST', cookie: offPre.cookie, csrf: offPre.body.csrfToken, body: {} })
  assert.equal(missing.status, 404)
  assert.equal(off.calls(), 0)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createApp } from '../src/app.js'
import { createLoginLimiter } from '../src/browser-sessions.js'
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
  const app = createApp({ collector: { snapshot: () => ({ status: 'error', error: 'PASSWORD=secret', session: 'secret', progress: { done: 1, total: 2 }, data: { dates: [], slots: [], venues: [], raw: 'secret' } }), scheduleOf: () => [{ expression: '* * * * *', command: 'secret', nextRunAt: null }] }, createPersonalContext: factory, sessionOptions: { now: () => clock, idleMs: 1000, absoluteMs: 5000 }, loginLimiter: createLoginLimiter({ now: () => clock, ...options.limiter }), ...options.appConfig })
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
  assert.match(pre.headers.get('set-cookie'), /HttpOnly/); assert.match(pre.headers.get('set-cookie'), /SameSite=Lax/)
  assert.doesNotMatch(pre.headers.get('set-cookie'), /Expires|Max-Age|Domain=/i)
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

test('logout during pending login cannot resurrect session; same username singleflight', async t => {
  let resolve, started
  const ready = new Promise(r => { started = r })
  let disposed = 0
  const f = await fixture(t, { factory: async ({ username }) => { started(); return new Promise(r => { resolve = () => r({ account: username, dispose: () => disposed++ }) }) } })
  const s = await f.session(); const pending = f.login(s); await ready
  const s2 = await f.session(); assert.equal((await f.login(s2)).status, 429)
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

test('login cooldown cannot be bypassed with a new browser session; failures sanitized', async t => {
  const f = await fixture(t, { limiter: { maxAttempts: 2 } })
  const r = await f.login(await f.session(), 'fail'); assert.equal(r.status, 502); assert.doesNotMatch(JSON.stringify(r.body), /secret|credentials|URL/)
  assert.equal((await f.login(await f.session(), 'fail')).status, 429); assert.equal(f.calls(), 1)
  assert.equal((await f.login(await f.session(), 'B')).status, 200)
  assert.equal((await f.login(await f.session(), 'C')).status, 429)
  f.tick(300001); assert.equal((await f.login(await f.session(), 'fail')).status, 502)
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

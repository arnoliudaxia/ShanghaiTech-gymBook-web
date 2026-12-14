import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SESSION_DEFAULTS, sessionTtlFromEnv } from '../src/session-config.js'
import { createBrowserSessions } from '../src/browser-sessions.js'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const source = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8')

test('defaults keep users signed in across browser restarts without touching disk', () => {
  const ttl = sessionTtlFromEnv({})
  assert.deepEqual(ttl.warnings, [])
  assert.equal(ttl.idleMs, SESSION_DEFAULTS.idleMs)
  assert.equal(ttl.absoluteMs, SESSION_DEFAULTS.absoluteMs)
  // 默认值必须明显长于旧的 30 分钟 / 12 小时，否则等于没改。
  assert.ok(ttl.idleMs >= 8 * HOUR)
  assert.ok(ttl.absoluteMs >= 30 * 24 * HOUR)
  // cookie 不得比绝对寿命活得更久。
  assert.equal(ttl.cookieMaxAgeMs, ttl.absoluteMs)
})

test('environment overrides are parsed in minutes and hours', () => {
  const ttl = sessionTtlFromEnv({ GYMBOOK_SESSION_IDLE_MINUTES: '90', GYMBOOK_SESSION_MAX_HOURS: '24' })
  assert.equal(ttl.idleMs, 90 * MINUTE)
  assert.equal(ttl.absoluteMs, 24 * HOUR)
  assert.equal(ttl.cookieMaxAgeMs, 24 * HOUR)
  assert.deepEqual(ttl.warnings, [])
})

test('malformed, zero, negative and out-of-range values fall back safely', () => {
  for (const bad of ['', '   ', 'abc', '0', '-5', 'NaN', 'Infinity', null]) {
    const ttl = sessionTtlFromEnv({ GYMBOOK_SESSION_IDLE_MINUTES: bad, GYMBOOK_SESSION_MAX_HOURS: bad })
    assert.equal(ttl.idleMs, SESSION_DEFAULTS.idleMs, `idle ${bad} must fall back`)
    assert.equal(ttl.absoluteMs, SESSION_DEFAULTS.absoluteMs, `absolute ${bad} must fall back`)
  }
  // 超出上限会被收敛，而不是让会话实际永不过期。
  const huge = sessionTtlFromEnv({ GYMBOOK_SESSION_IDLE_MINUTES: '999999999', GYMBOOK_SESSION_MAX_HOURS: '999999999' })
  assert.ok(huge.warnings.length > 0)
  assert.ok(huge.absoluteMs < 400 * 24 * HOUR)
})

test('idle can never exceed the absolute lifetime', () => {
  const ttl = sessionTtlFromEnv({ GYMBOOK_SESSION_IDLE_MINUTES: '10000', GYMBOOK_SESSION_MAX_HOURS: '2' })
  assert.equal(ttl.idleMs, ttl.absoluteMs)
  assert.ok(ttl.warnings.some(w => /绝对寿命/.test(w)))
})

test('cookies become persistent so closing the browser no longer forces a new login', () => {
  const sessions = createBrowserSessions({ now: () => 1000, idleMs: HOUR, absoluteMs: 24 * HOUR })
  let cookie
  const res = { cookie: (name, value, options) => { cookie = { name, value, options } } }
  sessions.create(res, { account: 'A' })
  sessions.close()
  assert.equal(cookie.name, 'gymbook_session')
  assert.equal(cookie.options.maxAge, 24 * HOUR, 'maxAge is required; a session cookie dies with the browser')
  assert.equal(cookie.options.httpOnly, true)
  assert.equal(cookie.options.sameSite, 'lax')
})

test('session lifetime stays in memory only: no credential ever reaches disk', () => {
  const sessionsSource = source('../src/browser-sessions.js')
  const configSource = source('../src/session-config.js')
  for (const [name, text] of [['browser-sessions', sessionsSource], ['session-config', configSource]]) {
    assert.doesNotMatch(text, /from 'node:fs'|writeFileSync|readFileSync/, `${name} must not touch the filesystem`)
  }
  // cookie 只装随机 token，绝不含账号密码。
  assert.match(sessionsSource, /res\.cookie\(cookieName, s\.id/)
  assert.doesNotMatch(sessionsSource, /password/)
})

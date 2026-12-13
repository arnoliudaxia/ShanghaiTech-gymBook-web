import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPersonalContext } from '../src/personal-context.js'
import { createAccountStore } from '../src/account-store.js'
import { createBookingService, prepareBooking, submitBooking, buildPayload } from '../src/booking.js'
import { createCancellationService } from '../src/cancellation.js'
import { createMemoryPortalStore, createPortalClient, provisionPortal, createPortalAuth } from '../src/portal.js'
import { CaptchaRequiredError, loginOa } from '../src/oa.js'
import { shanghaiNow } from '../../shared/booking-date.mjs'

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { resolve, promise } }
const response = (text, status = 200, headers = {}) => new Response(text, { status, headers })
const portalState = account => ({ account, cookies: [{ name: 'portal', value: 'private-cookie', domain: 'egate-new.shanghaitech.edu.cn', hostOnly: true, path: '/', secure: true }] })
const options = () => ({ venue: '网球场', date: shanghaiNow().date, slot: 1, siteId: '63_25', people: 1, owner: '测试', phone: '12345678' })
function fixture(t, { account = 'self', applicant = '999', result = 'empty', mutate, login, provision } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-context-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  let logins = 0, posts = 0, portalLogins = 0, formReads = 0, postedFields
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith('/getLoginUser')) return Response.json({ errcode: 0, data: { userAccount: account } })
    if (url.includes('AddRequestIframe.jsp')) {
      formReads++
      return response(`<form action="RequestOperation.jsp"><input name="workflowid" value="43364"><input name="formid" value="-248"><input name="field31876" value="${applicant}"><input name="x_addrequest_submit_token" value="token-${formReads}"></form>`)
    }
    if (url.endsWith('/RequestOperation.jsp')) {
      posts++
      assert.equal(new Headers(init.headers).get('cookie'), 'shkjdx_session=oa-private-cookie')
      postedFields = Object.fromEntries(new URLSearchParams(init.body))
      if (mutate) return mutate(url, init)
      return response(result === 'ok' ? `<script>wfforward('https://oa.shanghaitech.edu.cn/workflow/request/ViewRequest.jsp?requestid=${12344 + posts}')</script>` : result === 'failed' ? '流程提交失败' : '')
    }
    if (url.includes('/ViewRequest.jsp')) return response(Object.entries({ ...postedFields, requestid: String(12344 + posts) }).map(([k,v]) => `<input name="${k}" value="${v}">`).join(''))
    throw new Error('Unexpected fake URL: ' + url)
  }
  const deps = { username: ' Self ', password: 'private-password', accountStoreRoot: root, fetchImpl,
    loginOaImpl: login || (async () => { logins++; return 'oa-private-cookie' }),
    provisionPortalImpl: provision || (async () => { portalLogins++; return portalState(account) }) }
  return { root, deps, create: extra => createPersonalContext({ ...deps, ...extra }),
    get posts() { return posts }, get logins() { return logins }, get portalLogins() { return portalLogins }, get formReads() { return formReads } }
}

test('defaults fail closed without env, service authentication, or network', async t => {
  t.mock.method(globalThis, 'fetch', () => { throw new Error('No network') })
  await assert.rejects(prepareBooking(options()), /网页个人登录/)
  await assert.rejects(submitBooking(buildPayload(options())), /网页个人登录/)
  assert.throws(() => createBookingService(), /网页个人登录/)
  assert.throws(() => createCancellationService(), /Explicit personal/)
  assert.throws(() => createPortalClient(), /网页个人登录/)
  await assert.rejects(provisionPortal(), /Explicit personal/)
  await assert.rejects(createPersonalContext(), /网页个人登录/)
})

test('initial authentication requires OA, portal account equality, and trusted applicant', async t => {
  const f = fixture(t)
  const context = await f.create()
  assert.equal(context.account, 'self')
  assert.equal(f.logins, 1); assert.equal(f.portalLogins, 1)
  assert.equal('cookie' in await context.booking.fetchFormFields(), false)
  context.dispose()
  await assert.rejects(context.booking.fetchFormFields(), /disposed/)
  await assert.rejects(f.create({ loginOaImpl: async () => { throw Error('OA failed') } }), /OA failed/)
  await assert.rejects(f.create({ provisionPortalImpl: async () => portalState('other') }), /authentication failed/)
  const badUser = fixture(t, { account: 'other' })
  await assert.rejects(badUser.create({ provisionPortalImpl: async () => portalState('self') }), /mismatch/)
  const badApplicant = fixture(t, { applicant: 'not-an-id' })
  await assert.rejects(badApplicant.create(), /identity/)
})

test('same authenticated account shares booking journal/lock; contact changes cannot bypass unknown', async t => {
  const entered = deferred(), finish = deferred()
  const f = fixture(t, { mutate: async () => { entered.resolve(); await finish.promise; return response('') } })
  const a = await f.create(), b = await f.create()
  const plan = await a.booking.prepareBooking(options())
  const pending = a.booking.submitBooking(plan.payload)
  await entered.promise
  const busy = await b.booking.submitBooking({ ...plan.payload, field31889: 'new-phone', field31884: '2' })
  assert.equal(busy.state, 'unknown'); assert.equal(f.posts, 1)
  finish.resolve(); assert.equal((await pending).state, 'unknown')
  a.dispose()
  const replay = await b.booking.submitBooking({ ...plan.payload, field31888: 'different owner', field31889: 'changed', x_addrequest_submit_token: 'fresh-token' })
  assert.equal(replay.replayBlocked, true); assert.equal(f.posts, 1)
  b.dispose()
})

test('dispose during POST preserves unknown even if an unverified success string arrives; no replay', async t => {
  for (const result of ['', '提交成功']) {
    const entered = deferred(), finish = deferred()
    const f = fixture(t, { mutate: async () => { entered.resolve(); await finish.promise; return response(result) } })
    const a = await f.create()
    const plan = await a.booking.prepareBooking(options())
    const pending = a.booking.submitBooking(plan.payload)
    await entered.promise; a.dispose(); finish.resolve()
    const outcome = await pending
    assert.equal(outcome.state, 'unknown')
    const b = await f.create()
    assert.equal((await b.booking.submitBooking(plan.payload)).replayBlocked, true)
    assert.equal(f.posts, 1)
    assert.equal(b.booking.listBookings().length, 0)
    const disk = fs.readFileSync(path.join(f.root, fs.readdirSync(f.root)[0], 'records.json'), 'utf8')
    for (const secret of ['private-password', 'private-cookie', 'token-', 'field31876', 'RequestOperation.jsp']) assert.equal(disk.includes(secret), false)
    b.dispose()
  }
})

test('explicit failed booking can retry; storage failure cannot send a POST', async t => {
  const f = fixture(t, { result: 'failed' })
  const a = await f.create()
  const plan = await a.booking.prepareBooking(options())
  const readsBeforeSubmit = f.formReads
  assert.equal((await a.booking.submitBooking(plan.payload)).state, 'failed')
  assert.equal(f.formReads, readsBeforeSubmit, 'submit must not fetch another anti-replay token')
  assert.equal((await a.booking.submitBooking(plan.payload)).state, 'failed')
  assert.equal(f.posts, 2)
  const store = createAccountStore({ account: 'self', root: f.root })
  const broken = { ...store, journal: { get: () => null, set: () => { throw Error('disk unavailable') } } }
  const b = await f.create({ accountStoreFactory: () => broken })
  await assert.rejects(b.booking.submitBooking(plan.payload), /disk unavailable/)
  assert.equal(f.posts, 2)
  a.dispose(); b.dispose()
})

test('personal success records once; confirmed cancellation allows a genuinely new request', async t => {
  const f = fixture(t, { result: 'ok' })
  const context = await f.create()
  const plan = await context.booking.prepareBooking(options())
  const first = await context.booking.submitBooking(plan.payload)
  assert.equal(first.requestId, '12345'); assert.equal(first.ok, true)
  assert.equal(context.booking.quotaOf('6').used, true)
  context.booking.recordBooking({ venueType: '6', requestId: first.requestId })
  assert.equal(context.booking.listBookings().length, 1)
  context.booking.markBookingCancellation(first.requestId, { state: 'cancelled' })
  assert.equal(context.booking.quotaOf('6').used, false)
  const next = await context.booking.submitBooking(plan.payload)
  assert.equal(next.ok, true); assert.equal(next.requestId, '12346')
  assert.equal(f.posts, 2); assert.equal(context.booking.listBookings().length, 2)
  context.dispose()
})

test('assertActive stops new mutations after revocation, including await-before-send races', async t => {
  const f = fixture(t)
  let enabled = true
  const a = await f.create({ assertActive: () => { if (!enabled) throw Error('revoked') } })
  const plan = await a.booking.prepareBooking(options())
  enabled = false
  await assert.rejects(a.booking.submitBooking(plan.payload), /revoked/)
  assert.equal(f.posts, 0)
  a.dispose()
})

test('account stores isolate quota/history/journals and share same-account account-wide lock', t => {
  const f = fixture(t)
  const a = createAccountStore({ account: ' Self ', root: f.root })
  const b = createAccountStore({ account: 'self', root: f.root })
  const other = createAccountStore({ account: 'other', root: f.root })
  a.recordBooking({ venueType: '6', requestId: '123', password: 'DO NOT SAVE' })
  assert.equal(b.listBookings().length, 1); assert.equal(other.listBookings().length, 0)
  a.journal.set('123', { state: 'unknown', password: 'DO NOT SAVE' })
  assert.equal(b.journal.get('123').state, 'unknown'); assert.equal(other.journal.get('123'), null)
  const release = a.lock.acquire(); assert.equal(b.lock.acquire(), null)
  const releaseOther = other.lock.acquire(); assert.equal(typeof releaseOther, 'function')
  release(); releaseOther()
})

test('existing cross-process mutation guard fails closed and corrupt account data cannot be read', t => {
  const f = fixture(t)
  const store = createAccountStore({ account: 'self', root: f.root })
  store.recordBooking({ requestId: '12345', venueType: '6' })
  const directory = path.join(f.root, fs.readdirSync(f.root)[0])
  const guard = path.join(directory, '.mutation-lock')
  fs.mkdirSync(guard)
  assert.equal(store.lock.acquire(), null)
  fs.rmdirSync(guard)
  const release = store.lock.acquire(); assert.equal(typeof release, 'function'); release()
  fs.writeFileSync(path.join(directory, 'records.json'), 'corrupt')
  assert.throws(() => store.journal.get('12345'), /unavailable/)
  assert.throws(() => store.listBookings(), /unavailable/)
})

test('concurrent portal cookie writes merge with latest state; memory cooldown singleflights', async () => {
  const store = createMemoryPortalStore(portalState('self'))
  const gate = deferred(), entered = deferred()
  let requests = 0
  const client = createPortalClient({ store, expectedAccount: 'self', fetchImpl: async () => {
    const n = ++requests
    if (n === 1) { entered.resolve(); await gate.promise }
    return Response.json({ errcode: 0, data: { userAccount: 'self' } }, { headers: { 'set-cookie': `cookie${n}=value${n}; Path=/; Secure` } })
  } })
  const slow = client.getLoginUser(); await entered.promise
  await client.getLoginUser(); gate.resolve(); await slow
  assert.ok(store.get().cookies.some(c => c.name === 'cookie1'))
  assert.ok(store.get().cookies.some(c => c.name === 'cookie2'))
  let attempts = 0, clock = 100
  const auth = createPortalAuth({ now: () => clock, authenticate: async () => { attempts++; throw Error('bad') } })
  await Promise.allSettled([auth.refresh(), auth.refresh(), auth.refresh()])
  assert.equal(attempts, 1)
  await assert.rejects(auth.refresh()); assert.equal(attempts, 1)
  clock += 300001; await assert.rejects(auth.refresh()); assert.equal(attempts, 2)
})

test('portal provisioning defaults to returned in-memory state and enforces authenticated account', async () => {
  const makeFetch = account => async url => {
    if (url.endsWith('/getLoginHref')) return Response.json({ data: 'https://egate-new.shanghaitech.edu.cn/home' })
    if (url.endsWith('/home')) return response('portal', 200, { 'set-cookie': 'session=private; Path=/; Secure' })
    if (url.endsWith('/getLoginUser')) return Response.json({ data: { userAccount: account } })
    throw Error('Unexpected URL')
  }
  const state = await provisionPortal({ username: ' Self ', password: 'fake-only', fetchImpl: makeFetch('self') })
  assert.equal(state.account, 'self'); assert.equal(state.cookies[0].name, 'session')
  await assert.rejects(provisionPortal({ username: 'self', password: 'fake-only', fetchImpl: makeFetch('other') }), /mismatch/)
  let calls = 0
  await assert.rejects(provisionPortal({ username: 'self', password: 'fake-only', fetchImpl: async () => {
    calls++; return Response.json({ data: 'https://evil.invalid/' })
  } }), /redirect host/)
  assert.equal(calls, 1)
})

test('OA and portal surface CAS captcha without repeating the credential POST', async () => {
  const cas = 'https://ids.shanghaitech.edu.cn/authserver/login'
  const loginForm = '<input id="pwdEncryptSalt" value="1234567890123456"/><input name="execution" value="x"/><script>const captchaHint="请输入验证码"</script>'
  const challenge = '<input name="captchaResponse" required />'
  for (const initiallyRequired of [true, false]) {
    for (const portal of [false, true]) {
      let posts = 0
      const fetchImpl = async (url, init) => {
        if (url.endsWith('/getLoginHref')) return Response.json({ data: cas })
        if (url.startsWith('https://oa.shanghaitech.edu.cn/')) return response('', 302, { location: cas })
        assert.equal(url, cas)
        if (init.method === 'POST') { posts++; return response('<p>请输入验证码</p>', 200) }
        return response(loginForm + (initiallyRequired ? challenge : ''), 200)
      }
      const login = portal ? () => createPortalAuth({ authenticate: () => provisionPortal({ username: 'self', password: 'fake', fetchImpl }) }).refresh()
        : () => loginOa('self', 'fake', { fetchImpl })
      await assert.rejects(login(), CaptchaRequiredError)
      assert.equal(posts, initiallyRequired ? 0 : 1)
    }
  }
})

test('OA login refuses untrusted redirect and keeps CAS/OA cookies on their own origin', async () => {
  let calls = 0
  await assert.rejects(loginOa('self', 'fake', { fetchImpl: async () => { calls++; return response('', 302, { location: 'https://evil.invalid/' }) } }), /redirect host/)
  assert.equal(calls, 1)
  const observed = []
  await loginOa('self', 'fake', { fetchImpl: async (url, init) => {
    observed.push([url, init.headers.cookie || ''])
    if (observed.length === 1) return response('', 302, { location: 'https://ids.shanghaitech.edu.cn/authserver/login', 'set-cookie': 'oa=private; Path=/' })
    if (observed.length === 2) return response('<input id="pwdEncryptSalt" value="1234567890123456"/><input name="execution" value="x"/>', 200, { 'set-cookie': 'TGC=cas-private; Path=/' })
    if (observed.length === 3) return response('', 302, { location: 'https://oa.shanghaitech.edu.cn/home' })
    return response('home', 200, { 'set-cookie': 'shkjdx_session=ok; Path=/' })
  } })
  assert.equal(observed[1][1], '')
  assert.equal(observed[2][1], 'TGC=cas-private')
  assert.equal(observed[3][1], 'oa=private')
})

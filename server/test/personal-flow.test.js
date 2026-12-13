import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createApp } from '../src/app.js'
import { createPersonalContext } from '../src/personal-context.js'
import { shanghaiNow } from '../../shared/booking-date.mjs'

// Real HTTP app + real personal context; upstream authentication and all OA calls
// are injected fakes. This module never imports the collector or env loader.
test('personal HTTP flow uses isolated real contexts, hides tokens, and retains unknown guards across logout', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-flow-'))
  const operations = []
  const origin = 'http://localhost:5173'
  const app = createApp({
    allowedOrigins: [origin],
    collector: { snapshot: () => ({ status: 'ready', data: { dates: [], slots: [], venues: [], skipped: [], generatedAt: new Date().toISOString() } }) },
    createPersonalContext: ({ username, password, assertActive }) => createPersonalContext({
      username, password, assertActive, accountStoreRoot: root,
      loginOaImpl: async (account, secret) => {
        assert.equal(secret, 'fake-password')
        return `private-oa-${account}`
      },
      provisionPortalImpl: async ({ username: account }) => ({ account, cookies: [
        { name: 'portal', value: `private-portal-${account}`, domain: 'egate-new.shanghaitech.edu.cn', hostOnly: true, path: '/', secure: true },
      ] }),
      fetchImpl: async (url, init = {}) => {
        if (url.endsWith('/getLoginUser')) {
          const account = /private-portal-([a-z]+)/.exec(new Headers(init.headers).get('cookie'))?.[1]
          assert.ok(account)
          return Response.json({ errcode: 0, data: { userAccount: account } })
        }
        if (url.includes('AddRequestIframe.jsp')) {
          const account = /private-oa-([a-z]+)/.exec(new Headers(init.headers).get('cookie'))?.[1]
          assert.ok(account)
          return new Response(`<form action="RequestOperation.jsp"><input name="workflowid" value="43364"><input name="formid" value="-248"><input name="field31876" value="${account === 'alice' ? '101' : '202'}"><input name="x_addrequest_submit_token" value="secret-token-${account}"></form>`)
        }
        if (url.endsWith('/RequestOperation.jsp')) {
          operations.push({ cookie: new Headers(init.headers).get('cookie'), payload: Object.fromEntries(new URLSearchParams(init.body)) })
          throw new Error('Simulated lost response after write; never replay')
        }
        throw new Error(`Unexpected fake upstream route: ${url}`)
      },
    }),
  })
  const server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  t.after(async () => {
    app.locals.browserSessions.close()
    await new Promise(resolve => server.close(resolve))
    fs.rmSync(root, { recursive: true, force: true })
  })
  async function request(url, session = {}, body) {
    const response = await fetch(base + url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { origin, ...(session.cookie ? { cookie: session.cookie } : {}),
        ...(session.sessionVersion ? { 'x-session-version': session.sessionVersion } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-csrf-token': session.csrfToken || '' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { response, body: await response.json(), cookie: response.headers.getSetCookie()[0]?.split(';')[0] }
  }
  async function login(username) {
    const pre = await request('/api/auth/session')
    const logged = await request('/api/auth/login', { cookie: pre.cookie, ...pre.body }, { username, password: 'fake-password' })
    assert.equal(logged.response.status, 200)
    assert.equal(logged.body.user.account, username)
    return { ...logged.body, cookie: logged.cookie }
  }
  const denied = await request('/api/booking/quota')
  assert.equal(denied.response.status, 401)
  const alice = await login('alice')
  const bob = await login('bob')
  const input = { venue: '网球场', date: shanghaiNow().date, slot: 1, siteId: '63_25', siteName: '测试场地', venueId: 'test', people: 1, personType: '学生', thirdParty: '无', owner: '测试', phone: '12345678' }
  const preview = await request('/api/booking/prepare', alice, input)
  assert.equal(preview.response.status, 200)
  assert.equal(preview.body.payload, undefined)
  assert.equal(JSON.stringify(preview.body).includes('secret-token'), false)
  const first = await request('/api/booking/submit', alice, input)
  assert.equal(first.body.state, 'unknown')
  assert.equal(operations.length, 1)
  assert.equal(operations[0].cookie, 'shkjdx_session=private-oa-alice')
  assert.equal(operations[0].payload.field31876, '101')
  assert.equal(operations[0].payload.src, 'submit')
  const otherQuota = await request('/api/booking/quota', bob)
  assert.equal(otherQuota.response.status, 200)
  assert.equal(otherQuota.body.bookings.length, 0)
  const logout = await request('/api/auth/logout', alice, {})
  assert.equal(logout.body.authenticated, false)
  assert.equal((await request('/api/booking/quota', alice)).response.status, 401)
  const again = await login('alice')
  const replay = await request('/api/booking/submit', again, { ...input, owner: '另一个联系人', phone: '87654321' })
  assert.equal(replay.body.state, 'unknown')
  assert.equal(operations.length, 1, 'relogin or contact changes must not replay unknown mutation')
  assert.equal((await request('/api/booking/meta', bob)).body.defaults.phone, '')
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse, compileScript, compileTemplate } from '@vue/compiler-sfc'
import { createRenderer, createSSRApp, nextTick } from 'vue'
import { renderToString } from '@vue/server-renderer'

const source = readFileSync(new URL('./components/AccountPanel.vue', import.meta.url), 'utf8')
const CAS_LOGIN_URL = 'https://ids.shanghaitech.edu.cn/authserver/login'
async function renderAccount(state) {
  const { descriptor } = parse(source)
  const script = compileScript(descriptor, { id: 'account-test', inlineTemplate: true })
  const code = script.content
    .replace(/from ['"]vue['"]/g, `from ${JSON.stringify(import.meta.resolve('vue'))}`)
    .replace("import { auth, login, logout } from '../auth'",  `const auth = ${JSON.stringify(state)}; const login = () => {}; const logout = () => {};`)
  const { default: component } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
  return renderToString(createSSRApp(component))
}

test('logged-out account is a prominent login button with compatible accessible name and labelled form', async () => {
  const html = await renderAccount({ ready: true, authenticated: false, busy: false })
  assert.match(html, /aria-label="账号设置 · 登录个人账号"/)
  assert.match(html, /account-trigger-title">登录个人账号/)
  assert.ok(html.includes('<span>空闲可直接查询</span><span>预约、申请、撤销需登录</span>'))
  assert.match(html, /aria-describedby="account-trigger-detail"/)
  assert.match(html, /aria-busy="false"/)
  assert.doesNotMatch(html, /account-trigger-state|登录 →|account-trigger-status/)
  assert.match(source, /.account-trigger-detail > span { display: block; }/)
  assert.match(html, /<svg[^>]+aria-hidden="true"/)
  assert.match(html, /<label for="account-username">用户名<\/label>/)
  assert.match(html, /<label for="account-password">密码<\/label>/)
  assert.match(html, /aria-label="关闭账号设置"/)
  assert.ok(html.indexOf('<details>') > html.indexOf('</form>'))
  assert.match(html, /密码不保存在浏览器/)
  assert.doesNotMatch(html, /重新检查账号状态/)
})

test('signed-in and busy states retain account identity and usable dialog trigger', async () => {
  for (const busy of [false, true]) {
    const html = await renderAccount({ ready: true, authenticated: true, busy, user: { account: 'test-account' } })
    assert.match(html, /account-trigger-title">个人账号/)
    assert.match(html.replace(/<!--[\s\S]*?-->/g, ''), /account-trigger-detail">test-account/)
    assert.doesNotMatch(html, /空闲可直接查询|预约、申请、撤销需登录/)
    assert.match(html, busy ? /aria-busy="true"/ : /aria-busy="false"/)
    assert.match(html, busy ? /处理中…/ : /已登录/)
    assert.doesNotMatch(html.match(/<button[^>]*account-trigger[^>]*>/)[0], /disabled/)
    assert.match(html, busy ? /disabled[^>]*>退出个人账号/ : />退出个人账号/)
  }
})

test('checking state remains visible and described on the trigger before opening the dialog', async () => {
  for (const busy of [false, true]) {
    const html = await renderAccount({ ready: false, authenticated: false, busy })
    const button = html.match(/<button[^>]*account-trigger[\s\S]*?<\/button>/)[0]
    assert.match(button, /account-trigger-title">登录个人账号/)
    assert.match(button, /空闲可直接查询/)
    assert.match(button, /预约、申请、撤销需登录/)
    assert.match(button, /aria-describedby="account-trigger-detail account-trigger-status"/)
    assert.match(button, /aria-busy="true"/)
    assert.match(button, /id="account-trigger-status"[^>]*role="status">正在检查登录状态…/)
    assert.doesNotMatch(button, /disabled|登录 →/)
    if (busy) {
      assert.doesNotMatch(html, /account-username|account-password/)
      assert.match(html, /正在处理账号请求，请稍候。不会自动重试。/)
    } else assert.match(html, /account-username|account-password/)
  }
})

test('auth errors retain an accessible alert in the account dialog', async () => {
  const html = await renderAccount({ ready: true, authenticated: false, busy: false, error: '无法确认账号状态，请重新检查或登录。' })
  assert.match(html, /class="account-error" role="alert">无法确认账号状态，请重新检查或登录。/)
  assert.match(html, /空闲可直接查询/)
  assert.match(html, /预约、申请、撤销需登录/)
  assert.doesNotMatch(html, /account-trigger-status|登录 →/)
})

test('account keeps native dialog and password lifecycle without a status recheck action', () => {
  assert.match(source, /dialog\.value\.showModal\(\)/)
  assert.match(source, /usernameInput\.value\?\.focus\(\)/)
  assert.match(source, /trigger\.value\?\.focus\(\)/)
  assert.match(source, /@cancel="clearPassword" @close="clearPassword"/)
  assert.match(source, /onBeforeUnmount\(clearPassword\)/)
  assert.match(source, /const request = login\(username\.value\.trim\(\), password\.value\)\s+clearPassword\(\)/)
  assert.doesNotMatch(source, /refreshSession|account-check|重新检查账号状态/)
})

test('header stacks account below appearance, left-aligned and width-constrained', () => {
  const app = readFileSync(new URL('./App.vue', import.meta.url), 'utf8')
  const styles = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
  assert.match(app, /class="header-tools"><div class="header-appearance"><ThemePicker \/><\/div><div class="header-account"><AccountPanel \/><\/div><\/div><\/header>/)
  const tools = styles.match(/\.header-tools \{([^}]+)\}/)[1]
  assert.match(tools, /display: flex;/)
  assert.match(tools, /flex-direction: column;/)
  assert.match(tools, /align-items: flex-start;/)
  assert.match(styles, /\.header-appearance \{ min-width: 0; max-width: 100%; \}/)
  assert.match(styles, /\.header-account \{ width: 340px; min-width: 0; max-width: 100%; \}/)
  assert.match(styles, /@media \(max-width: 760px\) \{\s*\.header-tools \{ gap: 16px; \}\s*\.header-account \{ width: 100%; \}/)
  assert.match(styles, /\.header-tools \.theme-options \{ flex-wrap: wrap; \}/)
  // Only the guest notice is removed; the existing auth error stays visible outside the dialog.
  assert.doesNotMatch(app, /当前为公共查询模式|正在检查个人登录状态|<p v-else-if="!auth.authenticated"/)
  assert.match(app, /<p v-if="auth.error" class="notice notice-error" role="alert">{{ auth.error }}<\/p>/)
})

/* ---------- 交互验证：验证码手动登录指引（全部为前端 mock，不使用真实账号） ---------- */

const panelAuthUrl = `data:text/javascript,${encodeURIComponent(`
  import { reactive } from ${JSON.stringify(import.meta.resolve('vue'))}
  export const auth = reactive({ ready: true, authenticated: false, user: null, busy: false, error: '' })
  export const login = (...args) => globalThis.accountPanelAuth.login(...args)
  export const logout = (...args) => globalThis.accountPanelAuth.logout(...args)
`)}`

async function compileInteractivePanel() {
  const { descriptor } = parse(source)
  const resolveSpec = spec => spec === 'vue'
    ? import.meta.resolve('vue')
    : spec.endsWith('/auth')
      ? panelAuthUrl
      : new URL(/\.(js|mjs)$/.test(spec) ? spec : `${spec}.js`, new URL('./components/AccountPanel.vue', import.meta.url)).href
  const rewrite = code => code.replace(/from (['"])([^'"]+)\1/g, (match, quote, spec) => `from ${JSON.stringify(resolveSpec(spec))}`)
  const scriptCode = rewrite(compileScript(descriptor, { id: 'account-captcha-test' }).content)
  const { default: component } = await import(`data:text/javascript;base64,${Buffer.from(scriptCode).toString('base64')}`)
  const templateCode = rewrite(compileTemplate({
    source: descriptor.template.content, filename: 'AccountPanel.vue', id: 'account-captcha-test',
    compilerOptions: { mode: 'module', prefixIdentifiers: true, hoistStatic: false },
  }).code)
  const { render } = await import(`data:text/javascript;base64,${Buffer.from(templateCode).toString('base64')}`)
  return { component, render }
}

// 无 DOM 的最小宿主：保留真实模板输出，便于断言渲染结果。
const escapeHtml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const hostNode = type => ({
  type, props: {}, children: [], parent: null, text: '', raw: '', value: '', composing: false,
  // v-model 指令需要最少的元素接口，无需真实 DOM。
  addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, getRootNode() { return this },
})
function hostInsert(node, parent, anchor = null) {
  if (node.parent) node.parent.children = node.parent.children.filter(child => child !== node)
  node.parent = parent
  const index = anchor ? parent.children.indexOf(anchor) : -1
  if (index < 0) parent.children.push(node)
  else parent.children.splice(index, 0, node)
}
const hostRenderer = createRenderer({
  createElement: hostNode,
  createText: text => ({ ...hostNode('#text'), text }),
  createComment: text => ({ ...hostNode('#comment'), text }),
  insertStaticContent(content, parent, anchor) {
    const node = { ...hostNode('#static'), raw: content }
    hostInsert(node, parent, anchor)
    return [node, node]
  },
  setText(node, text) { node.text = text },
  setElementText(node, text) { node.children = []; node.text = text },
  patchProp(node, key, previous, next) { node.props[key] = next },
  parentNode: node => node.parent,
  nextSibling(node) { return node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null },
  insert: hostInsert,
  remove(node) { if (node.parent) node.parent.children = node.parent.children.filter(child => child !== node) },
})
function serializeNode(node) {
  if (!node) return ''
  if (node.type === '#text') return node.text ? escapeHtml(node.text) : ''
  if (node.type === '#comment') return ''
  if (node.type === '#static') return node.raw
  const attrs = Object.entries(node.props)
    .map(([key, value]) => value == null || value === false || typeof value === 'object' ? '' : value === true ? ` ${key}` : ` ${key}="${escapeHtml(value)}"`)
    .join('')
  const inner = node.text ? escapeHtml(node.text) : node.children.map(serializeNode).join('')
  return `<${node.type}${attrs}>${inner}</${node.type}>`
}

const captchaMessage = '统一认证要求验证码。请先在统一认证页面手动登录并完成验证码，然后返回这里重试。'
const rejectCaptcha = () => Promise.reject(Object.assign(new Error(captchaMessage), { code: 'CAPTCHA_REQUIRED', manualLoginUrl: 'https://evil.example/login' }))
async function captchaFixture(t) {
  const { component: Component, render } = await compileInteractivePanel()
  let state
  // 用 setup 绑定本身作为渲染上下文（生产构建不再暴露 script setup 代理），同时留在外部供断言。
  Component.render = function (context, cache) { state = this.$.setupState; return render(state, cache) }
  const { auth } = await import(panelAuthUrl)
  Object.assign(auth, { ready: true, authenticated: false, user: null, busy: false, error: '' })
  const requests = []
  let handler = async () => {}
  globalThis.accountPanelAuth = { login: (...args) => { requests.push(args); return handler(...args) }, logout: async () => {} }
  // v-model 更新时会做 instanceof Document 检查；提供最小构造器，避免依赖真实 DOM。
  const previousGlobals = ['Document', 'ShadowRoot'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)])
  for (const name of ['Document', 'ShadowRoot']) if (!(name in globalThis)) globalThis[name] = class {}
  const root = hostNode('root')
  const app = hostRenderer.createApp(Component)
  app.mount(root)
  await nextTick()
  t.after(() => {
    app.unmount()
    delete globalThis.accountPanelAuth
    for (const [name, descriptor] of previousGlobals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  })
  return {
    auth, requests, state: () => state,
    html: () => root.children.map(serializeNode).join(''),
    handle: value => { handler = value },
    // 走真实 submit：填入表单、提交、等待组件内部的失败处理完成。
    async submit(username = 'A', password = 'secret-password') {
      state.username = username
      state.password = password
      await state.submit()
      await nextTick()
    },
  }
}

test('pending login hides the form; failure brings it back with the password cleared', async t => {
  const f = await captchaFixture(t)
  let rejectLogin
  f.handle(() => {
    f.auth.busy = true
    return new Promise((_, reject) => { rejectLogin = reject }).finally(() => { f.auth.busy = false })
  })
  assert.match(f.html(), /id="account-username"/)
  const pending = f.submit()
  await nextTick()
  assert.doesNotMatch(f.html(), /<form|account-username|account-password|secret-password/)
  assert.match(f.html(), /role="status">正在处理账号请求/)
  rejectLogin(new Error('mock login failure'))
  await pending
  assert.match(f.html(), /id="account-username"/)
  assert.match(f.html(), /id="account-password"/)
  assert.match(f.html(), /role="alert">登录未完成/)
  assert.equal(f.state().username, 'A')
  assert.equal(f.state().password, '')
  assert.equal(f.requests.length, 1)
})

test('captcha rejection shows inline manual-login steps with the fixed HTTPS CAS link', async t => {
  const f = await captchaFixture(t)
  f.auth.error = captchaMessage
  f.handle(rejectCaptcha)
  await f.submit()
  const state = f.state()
  assert.equal(state.captchaRequired, true)
  assert.equal(state.password, '')
  assert.equal(state.error, captchaMessage)
  const html = f.html()
  assert.match(html, /<section[^>]*class="account-captcha"[^>]*>/)
  assert.match(html, /请手动完成统一认证登录/)
  const link = html.match(/<a\b[^>]*>/)[0]
  assert.match(link, /href="https:\/\/ids\.shanghaitech\.edu\.cn\/authserver\/login"/)
  assert.match(link, /target="_blank"/)
  assert.match(link, /rel="noopener noreferrer"/)
  assert.equal(html.split(CAS_LOGIN_URL).length - 1 >= 2, true) // 链接地址可见，可手动复制
  // 响应携带的跳转地址不会被采用，链接固定。
  assert.doesNotMatch(html, /evil\.example/)
  // 明确需要用户返回后自己再次提交，不做自动重发。
  assert.match(html, /不会自动打开统一认证页面/)
  assert.match(html, /也不会自动重试登录/)
  assert.match(html, /回到本页，在下方重新输入密码，再点一次“登录个人账号”提交。/)
  assert.deepEqual(f.requests, [['A', 'secret-password']])
  // 焦点触发的身份刷新（成功时清空 auth.error）后指引仍然保留，且不重新登录。
  f.auth.error = ''
  await nextTick()
  assert.equal(f.state().captchaRequired, true)
  assert.match(f.html(), /<section[^>]*class="account-captcha"[^>]*>/)
  assert.equal(f.state().error, captchaMessage)
  assert.deepEqual(f.requests, [['A', 'secret-password']])
})

test('next submission clears captcha guidance and shows the current public login error', async t => {
  const f = await captchaFixture(t)
  f.auth.error = captchaMessage
  f.handle(rejectCaptcha)
  await f.submit()
  assert.equal(f.state().captchaRequired, true)
  const publicMessage = '登录过于频繁，请五分钟后重试'
  f.handle(async () => {
    f.auth.error = '' // 即使后台状态刷新已清空全局提示，本次错误仍应展示。
    throw Object.assign(new Error('internal details'), { code: 'LOGIN_LIMITED', publicMessage })
  })
  await f.submit('A', 'wrong')
  assert.equal(f.state().captchaRequired, false)
  assert.doesNotMatch(f.html(), /account-captcha|internal details/)
  assert.match(f.html(), /role="alert">登录过于频繁，请五分钟后重试/)
  assert.deepEqual(f.requests, [['A', 'secret-password'], ['A', 'wrong']])
})

test('confirmed sign-in clears any lingering captcha guidance', async t => {
  const f = await captchaFixture(t)
  f.auth.error = captchaMessage
  f.handle(rejectCaptcha)
  await f.submit()
  assert.equal(f.state().captchaRequired, true)
  f.auth.user = { account: 'A' }
  f.auth.authenticated = true
  await nextTick()
  assert.equal(f.state().captchaRequired, false)
  assert.equal(f.state().error, '')
  assert.doesNotMatch(f.html(), /account-captcha/)
  assert.match(f.html(), /个人账号/)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse, compileScript } from '@vue/compiler-sfc'
import { createSSRApp } from 'vue'
import { renderToString } from '@vue/server-renderer'

const source = readFileSync(new URL('./components/AccountPanel.vue', import.meta.url), 'utf8')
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
  assert.match(html, /预约 · 申请 · 撤销/)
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
    assert.match(html, /account-trigger-detail">test-account/)
    assert.match(html, busy ? /处理中…/ : /已登录/)
    assert.doesNotMatch(html.match(/<button[^>]*account-trigger[^>]*>/)[0], /disabled/)
    assert.match(html, busy ? /disabled[^>]*>退出个人账号/ : />退出个人账号/)
  }
  const html = await renderAccount({ ready: false, authenticated: false, busy: true })
  assert.match(html, /disabled[^>]*>登录中…/)
  assert.match(html, /正在检查登录状态/)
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

test('header groups appearance and account with wrapping layouts', () => {
  const app = readFileSync(new URL('./App.vue', import.meta.url), 'utf8')
  const styles = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
  assert.match(app, /class="header-appearance"><ThemePicker/)
  assert.match(app, /class="header-account"><AccountPanel/)
  assert.match(styles, /\.header-account \{ flex-basis: 100%; \}/)
  assert.match(styles, /\.header-tools \.theme-options \{ flex-wrap: wrap; \}/)
})

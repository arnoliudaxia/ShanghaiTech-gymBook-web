<script setup>
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { auth, login, logout } from '../auth'
// 固定地址：只指向统一认证登录页，绝不采用响应里的跳转地址。
const CAS_LOGIN_URL = 'https://ids.shanghaitech.edu.cn/authserver/login'
const dialog = ref(null)
const trigger = ref(null)
const usernameInput = ref(null)
const username = ref('')
const password = ref('')
const error = ref('')
const captchaRequired = ref(false)
function clearPassword() { password.value = '' }
async function open() {
  error.value = ''
  dialog.value.showModal()
  await nextTick()
  usernameInput.value?.focus()
}
function close() { clearPassword(); dialog.value.close(); trigger.value?.focus() }
async function submit() {
  if (auth.busy) return
  // 每次提交都是新的尝试：先撤掉上一次的验证码指引，不自动重发。
  error.value = ''
  captchaRequired.value = false
  // 立即清空输入，密码仅传给本次请求，不存储或广播。
  const request = login(username.value.trim(), password.value)
  clearPassword()
  try { await request } catch (failure) {
    captchaRequired.value = failure?.code === 'CAPTCHA_REQUIRED'
    error.value = failure?.publicMessage || auth.error || (captchaRequired.value
      ? '统一认证要求验证码，需手动完成登录后再提交。'
      : '登录未完成，请检查账号、密码或网络后重试。')
  }
}
async function signOut() {
  error.value = ''
  captchaRequired.value = false
  clearPassword()
  try { await logout() } catch { error.value = '退出未确认。个人界面已清空，请检查账号状态；浏览器会话可能仍有效。' }
}
// 确认本站已登录后，不再显示验证码指引。
watch(() => auth.authenticated, authenticated => { if (authenticated) { captchaRequired.value = false; error.value = '' } })
onBeforeUnmount(clearPassword)
</script>
<template>
  <button ref="trigger" class="account-trigger" :class="{ 'is-authenticated': auth.authenticated }" type="button" :aria-label="`账号设置 · ${auth.authenticated ? '个人账号 · ' + auth.user.account : '登录个人账号'}${auth.busy ? ' · 处理中…' : ''}`" :aria-describedby="`account-trigger-detail${!auth.ready ? ' account-trigger-status' : ''}`" :aria-busy="!auth.ready || auth.busy" aria-haspopup="dialog" aria-controls="account-dialog" @click="open">
    <svg class="account-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="8" r="3.5" /><path d="M4.5 21v-2a7.5 7.5 0 0 1 15 0v2" /></svg>
    <span class="account-trigger-copy">
      <span class="account-trigger-title">{{ auth.authenticated ? '个人账号' : '登录个人账号' }}</span>
      <span id="account-trigger-detail" class="account-trigger-detail"><template v-if="auth.authenticated">{{ auth.user.account }}</template><template v-else><span>空闲可直接查询</span><span>预约、申请、撤销需登录</span></template></span>
      <span v-if="!auth.ready" id="account-trigger-status" class="account-trigger-detail" role="status">正在检查登录状态…</span>
    </span>
    <span v-if="auth.busy || auth.authenticated" class="account-trigger-state">{{ auth.busy ? '处理中…' : '已登录' }}</span>
  </button>
  <dialog id="account-dialog" ref="dialog" class="account-dialog" aria-labelledby="account-heading" aria-describedby="account-help" @cancel="clearPassword" @close="clearPassword">
    <header class="account-heading"><h2 id="account-heading">{{ auth.authenticated ? '个人账号' : '登录个人账号' }}</h2><button type="button" class="account-close" aria-label="关闭账号设置" @click="close"><span aria-hidden="true">×</span> 关闭</button></header>
    <p id="account-help" class="account-intro">{{ auth.authenticated ? '管理你的登录身份与个人预约。' : '使用自己的账号预约场馆、提交申请或撤销。' }}</p>
    <p v-if="!auth.ready" role="status">正在检查登录状态…</p>
    <p v-if="auth.busy" role="status">正在处理账号请求，请稍候。不会自动重试。</p>
    <p v-if="error || auth.error" class="account-error" role="alert">{{ error || auth.error }}</p>
    <template v-if="auth.authenticated">
      <p class="account-identity" role="status">当前个人账号<strong>{{ auth.user.account }}</strong></p>
      <button class="btn-primary" type="button" :disabled="auth.busy" @click="signOut">退出个人账号</button>
      <p>切换账号请先退出。切换后将清空联系人、申请列表、配额和预约选择。</p>
    </template>
    <form v-else-if="!auth.busy" @submit.prevent="submit">
      <section v-if="captchaRequired" class="account-captcha" aria-labelledby="account-captcha-heading">
        <h3 id="account-captcha-heading">请手动完成统一认证登录</h3>
        <p>统一认证本次要求验证码，自动登录已停止。本站不会自动打开统一认证页面，也不会自动重试登录。</p>
        <ol>
          <li>在新标签页打开 <a :href="CAS_LOGIN_URL" target="_blank" rel="noopener noreferrer">统一认证登录页</a>（<code>{{ CAS_LOGIN_URL }}</code>）。</li>
          <li>在该页面输入账号和验证码，自己完成手动登录。</li>
          <li>回到本页，在下方重新输入密码，再点一次“登录个人账号”提交。</li>
        </ol>
        <p>密码已清空，需要重新输入。如仍处于登录冷却期，请等约 5 分钟再试。</p>
      </section>
      <label for="account-username">用户名</label>
      <input id="account-username" ref="usernameInput" v-model="username" name="username" autocomplete="username" required autocapitalize="none" spellcheck="false" />
      <label for="account-password">密码</label>
      <input id="account-password" v-model="password" name="password" type="password" autocomplete="current-password" required />
      <button class="btn-primary" type="submit" :disabled="!auth.ready">登录个人账号</button>
    </form>
    <div class="account-privacy">
      <p>密码不保存在浏览器。退出或会话过期后需重新登录。</p>
      <details>
        <summary>登录与安全说明</summary>
        <p>公共账号仅用于查询空闲；浏览器标签页共享登录身份。个人会话仅保存在后端内存中，服务重启后需重新登录。</p>
        <p>密码经 HTTPS 提交，使用 HttpOnly 浏览器会话 cookie。本地开发的回环地址 localhost / 127.0.0.1 / [::1] 允许 HTTP。</p>
      </details>
    </div>
  </dialog>
</template>
<style scoped>
.account-trigger, .account-close { font: inherit; cursor: pointer; }
.account-trigger { display: flex; align-items: center; gap: 12px; box-sizing: border-box; min-width: 0; width: 100%; max-width: 100%; min-height: 70px; padding: 14px 18px; border: 1px solid var(--ink); border-radius: 14px; background: var(--ink); color: #fff; text-align: left; box-shadow: 0 4px 12px var(--day-line); }
.account-trigger:hover { box-shadow: 0 0 0 2px var(--surface), 0 0 0 4px var(--ink); }
.account-icon { width: 26px; height: 26px; flex: none; }
.account-trigger-copy { display: grid; gap: 4px; min-width: 0; flex: 1; overflow-wrap: anywhere; }
.account-trigger-title { font-size: var(--fs-2); font-weight: 800; line-height: 1.4; }
.account-trigger-detail { font-size: var(--fs-1); line-height: 1.5; }
.account-trigger-detail > span { display: block; }
.account-trigger-state { flex: none; font-size: var(--fs-1); font-weight: 700; }
.account-trigger.is-authenticated { background: var(--surface); color: var(--ink); border-width: 2px; }
.account-close { display: inline-flex; align-items: center; justify-content: center; gap: 6px; flex: none; min-height: 44px; padding: 8px 12px; border: 1px solid var(--line); border-radius: 9px; background: var(--bg); color: var(--ink); font-size: var(--fs-1); }
.account-close span { font-size: var(--fs-3); line-height: 1; }
.account-dialog { box-sizing: border-box; width: min(480px, calc(100vw - 32px)); max-height: calc(100dvh - 32px); overflow: auto; padding: 24px; border: 1px solid var(--line); border-radius: 16px; background: var(--surface); color: var(--ink); }
.account-dialog::backdrop { background: #10251bcc; }
.account-heading { display: flex; gap: 12px; align-items: center; justify-content: space-between; }
h2 { margin: 0; font-size: var(--fs-3); overflow-wrap: anywhere; }
p { font-size: var(--fs-2); line-height: 1.8; overflow-wrap: anywhere; }
.account-intro { margin: 12px 0 24px; color: var(--muted); font-size: var(--fs-2); }
.account-identity { display: grid; gap: 4px; padding: 16px; border: 1px solid var(--line); border-radius: 10px; background: var(--bg); }
.account-identity strong { font-size: var(--fs-3); }
.account-captcha { display: grid; gap: 8px; margin: 0 0 4px; padding: 14px 16px; border: 1px solid var(--accent-soft-deep); border-radius: 10px; background: var(--bg); }
.account-captcha h3 { margin: 0; font-size: var(--fs-2); }
.account-captcha p, .account-captcha li { margin: 0; font-size: var(--fs-2); line-height: 1.8; }
.account-captcha ol { display: grid; gap: 6px; margin: 0; padding-left: 20px; }
.account-captcha a { color: var(--ink); font-weight: 700; }
.account-captcha code { font-size: var(--fs-1); overflow-wrap: anywhere; }
.account-privacy { margin-top: 24px; padding-top: 16px; border-top: 1px solid var(--line); color: var(--muted); }
.account-privacy > p { margin: 0 0 10px; }
summary { width: fit-content; padding: 5px 0; cursor: pointer; font-size: var(--fs-1); }
form { display: grid; gap: 10px; }
label { font-size: var(--fs-2); font-weight: 700; }
input { box-sizing: border-box; min-width: 0; width: 100%; padding: 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--bg); color: var(--ink); font: inherit; }
form button { margin-top: 8px; min-height: 46px; }
@media (max-width: 560px) { .account-dialog { padding: 20px; } }
.account-error { color: var(--error-text); }
button:disabled { opacity: .55; cursor: not-allowed; }
:focus-visible { outline: 3px solid var(--accent-soft-deep); outline-offset: 3px; }
</style>

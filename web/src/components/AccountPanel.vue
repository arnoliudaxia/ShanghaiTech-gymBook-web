<script setup>
import { nextTick, onBeforeUnmount, ref } from 'vue'
import { auth, login, logout, refreshSession } from '../auth'
const dialog = ref(null)
const trigger = ref(null)
const usernameInput = ref(null)
const username = ref('')
const password = ref('')
const error = ref('')
const checking = ref(false)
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
  error.value = ''
  // 立即清空输入，密码仅传给本次请求，不存储或广播。
  const request = login(username.value.trim(), password.value)
  clearPassword()
  try { await request } catch { error.value = auth.error || '登录未完成，请检查账号、密码或网络后重试。' }
}
async function signOut() {
  error.value = ''
  clearPassword()
  try { await logout() } catch { error.value = '退出未确认。个人界面已清空，请检查账号状态；浏览器会话可能仍有效。' }
}
async function check() {
  checking.value = true
  error.value = ''
  try { await refreshSession() } catch { error.value = '无法确认账号状态，请稍后再试。' }
  finally { checking.value = false }
}
onBeforeUnmount(clearPassword)
</script>
<template>
  <button ref="trigger" class="account-trigger" type="button" aria-haspopup="dialog" aria-controls="account-dialog" @click="open">
    账号设置 · {{ auth.busy ? '处理中…' : auth.authenticated ? auth.user.account : '未登录' }}
  </button>
  <dialog id="account-dialog" ref="dialog" class="account-dialog" aria-labelledby="account-heading" aria-describedby="account-help" @cancel="clearPassword" @close="clearPassword">
    <header class="account-heading"><h2 id="account-heading">个人账号设置</h2><button type="button" class="account-close" aria-label="关闭账号设置" @click="close">×</button></header>
    <p id="account-help">公共账号只用于查询空闲。预约、申请与撤销需登录你自己的账号；浏览器标签页共享登录身份。</p>
    <p>密码仅经 HTTPS 提交至后端（回环 localhost / 127.0.0.1 / [::1] 本地开发允许 HTTP），不保存在浏览器存储。个人会话仅在后端内存中，使用 HttpOnly 浏览器会话 cookie；退出、过期或服务重启后需重新登录。</p>
    <p v-if="!auth.ready" role="status">正在检查登录状态…</p>
    <p v-if="auth.busy" role="status">正在处理账号请求，请稍候。不会自动重试。</p>
    <p v-if="error || auth.error" class="account-error" role="alert">{{ error || auth.error }}</p>
    <template v-if="auth.authenticated">
      <p role="status">当前个人账号：<strong>{{ auth.user.account }}</strong></p>
      <button class="btn-primary" type="button" :disabled="auth.busy" @click="signOut">退出个人账号</button>
      <p>切换账号请先退出。切换后将清空联系人、申请列表、配额和预约选择。</p>
    </template>
    <form v-else @submit.prevent="submit">
      <label for="account-username">用户名</label>
      <input id="account-username" ref="usernameInput" v-model="username" name="username" autocomplete="username" required :disabled="auth.busy" autocapitalize="none" spellcheck="false" />
      <label for="account-password">密码</label>
      <input id="account-password" v-model="password" name="password" type="password" autocomplete="current-password" required :disabled="auth.busy" />
      <button class="btn-primary" type="submit" :disabled="auth.busy || !auth.ready">{{ auth.busy ? '登录中…' : '登录个人账号' }}</button>
    </form>
    <button class="account-check" type="button" :disabled="auth.busy || checking" @click="check">{{ checking ? '检查中…' : '重新检查账号状态' }}</button>
  </dialog>
</template>
<style scoped>
.account-trigger, .account-close, .account-check { font: inherit; color: var(--ink); border: 1px solid var(--line); border-radius: 9px; background: var(--surface); padding: 9px 12px; cursor: pointer; }
.account-trigger { max-width: 100%; overflow-wrap: anywhere; font-size: 12px; }
.account-dialog { box-sizing: border-box; width: min(480px, calc(100vw - 32px)); max-height: calc(100dvh - 32px); overflow: auto; padding: 24px; border: 1px solid var(--line); border-radius: 16px; background: var(--surface); color: var(--ink); }
.account-dialog::backdrop { background: #10251bcc; }
.account-heading { display: flex; gap: 12px; align-items: center; justify-content: space-between; }
h2 { margin: 0; font-size: 20px; }
p { font-size: 13px; line-height: 1.8; overflow-wrap: anywhere; }
form { display: grid; gap: 10px; }
label { font-size: 13px; }
input { box-sizing: border-box; min-width: 0; width: 100%; padding: 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--bg); color: var(--ink); font: inherit; }
form button { margin-top: 8px; }
.account-error { color: var(--error-text); }
.account-check { margin-top: 16px; font-size: 12px; }
button:disabled { opacity: .55; cursor: not-allowed; }
:focus-visible { outline: 3px solid var(--accent-soft-deep); outline-offset: 3px; }
</style>

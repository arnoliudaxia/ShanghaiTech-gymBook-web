<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { fetchSnapshot } from './api'
import { auth, startAuthSync } from './auth'
import AccountPanel from './components/AccountPanel.vue'
import { nowInShanghai } from './time'
import { allVenues, groupVenues, isVisibleVenueName } from './sports'
import SportExplorer from './components/SportExplorer.vue'
import ThemePicker from './components/ThemePicker.vue'
import VenueSelector from './components/VenueSelector.vue'
import VenueGrid from './components/VenueGrid.vue'
import ApplicationsPanel from './components/ApplicationsPanel.vue'

const snap = ref({ status: 'idle', data: null })
const now = ref(nowInShanghai())
const clock = ref(Date.now())
const selected = ref(null)
const quotaVersion = ref(0)
const selectedSport = ref(null)
const networkError = ref('')
const initialLoading = ref(true)
let pollTimer, clockTimer, controller
let disposed = false
let stopAuth
const data = computed(() => snap.value.data)
const venues = computed(() => allVenues(data.value))
const skipped = computed(() => (data.value?.skipped ?? []).filter(isVisibleVenueName))
const missing = computed(() => {
  const count = Number(data.value?.missing ?? 0)
  return Number.isFinite(count) && count > 0 ? count : 0
})
const groups = computed(() => groupVenues(venues.value))
const group = computed(() => groups.value.find(g => g.id === selectedSport.value) ?? groups.value[0])
const current = computed(() => group.value?.venues.find(v => v.id === selected.value) ?? group.value?.venues[0])
const schedule = computed(() => snap.value.schedule ?? [])
const countdown = computed(() => {
  const times = schedule.value.map(r => Date.parse(r.nextRunAt)).filter(Number.isFinite)
  if (!times.length) return '等待定时采集'
  const sec = Math.max(0, Math.round((Math.min(...times) - clock.value) / 1000))
  return sec ? `${Math.floor(sec / 60)}分${sec % 60}秒后采集` : '等待下一次采集'
})
const updatedAt = computed(() => {
  const value = data.value?.generatedAt ?? snap.value.finishedAt
  if (!value || !Number.isFinite(Date.parse(value))) return '—'
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(value))
})
function bookingConfirmed({ venueId, date, slotLabel, court, generation }) {
  if (generation !== auth.generation) return
  // 轮询可能已替换快照；始终按提交场馆 ID 更新当前数据。
  const venue = data.value?.venues?.find(venue => venue.id === venueId)
  const list = venue?.availability?.[date]?.[slotLabel]
  if (!Array.isArray(list)) return
  const index = list.indexOf(court)
  if (index >= 0) list.splice(index, 1)
}
async function load() {
  if (controller) return
  controller = new AbortController()
  const timeout = setTimeout(() => controller?.abort(), 20000)
  try {
    const next = await fetchSnapshot(controller.signal)
    if (!disposed) { snap.value = { ...next, data: next.data ?? snap.value.data }; networkError.value = '' }
  } catch (error) {
    if (!disposed) networkError.value = `同步失败：${error.name === 'AbortError' ? '请求超时' : error.message}。30 秒轮询将自动重试。`
  } finally { clearTimeout(timeout); controller = null; initialLoading.value = false }
}
onMounted(() => {
  stopAuth = startAuthSync()
  load()
  pollTimer = setInterval(load, 30000)
  clockTimer = setInterval(() => { clock.value = Date.now(); now.value = nowInShanghai() }, 1000)
})
onBeforeUnmount(() => { stopAuth?.(); disposed = true; clearInterval(pollTimer); clearInterval(clockTimer); controller?.abort() })
</script>
<template>
  <a class="skip-link" href="#main-content">跳至主要内容</a>
  <div class="page-shell">
    <header class="site-header"><div class="topline">
      <div class="brand"><div class="brand-mark" aria-hidden="true"><svg viewBox="0 0 44 44" fill="none"><rect x="5" y="5" width="34" height="34" rx="3"/><path d="M22 5v34M5 22h34"/><circle cx="22" cy="22" r="7"/></svg></div><h1 class="brand-name">上科大场馆空闲</h1></div>
      <div class="sync-status"><span class="sync-dot" aria-hidden="true"></span><span>数据更新于 <strong>{{ updatedAt }}</strong></span><span class="sync-separator">·</span><span>每 30 秒同步</span></div>
    </div>
    <div class="header-tools"><div class="header-appearance"><ThemePicker /></div><div class="header-account"><AccountPanel /></div></div></header>
    <main id="main-content" tabindex="-1">
      <p v-if="auth.error" class="notice notice-error" role="alert">{{ auth.error }}</p>
      <p v-else-if="!auth.authenticated" class="notice" role="status">{{ !auth.ready ? '正在检查个人登录状态…' : '当前为公共查询模式。可查看空闲详情；预约、申请与撤销请点击页首「登录个人账号」。' }}</p>
      <div v-if="networkError || snap.status === 'error'" class="notice notice-error" role="alert">
        {{ networkError || `采集失败：${snap.error || '未知错误'}` }}<span v-if="data"> 当前保留上次快照，请留意更新时间。</span>
      </div>
      <div v-if="initialLoading || snap.status === 'loading'" class="notice" role="status">
        {{ initialLoading ? '正在读取场馆快照…' : `正在采集 ${snap.progress?.done ?? 0} / ${snap.progress?.total ?? '…'} 个时段…` }}
        <span v-if="data"> 采集期间展示上次快照。</span>
      </div>

      <template v-if="data && groups.length">
        <SportExplorer :groups="groups" :selected="group.id" @select="selectedSport = $event" />
        <VenueSelector :group="group" :selected="current.id" :total="venues.length" @select="selected = $event" />
        <VenueGrid :key="auth.generation" :venue="current" :dates="data.dates" :slots="data.slots" :now="now" :quota-version="quotaVersion" @booking-confirmed="bookingConfirmed" />
      </template>
      <div v-else-if="!initialLoading" class="empty" role="status"><h2>{{ data ? '暂无场馆数据' : '等待场馆快照' }}</h2><p>{{ countdown }}。页面不手动触发 OA 空闲采集。</p></div>
      <div class="data-notes" v-if="data && (skipped.length || missing)">
        <p v-if="skipped.length">本次未采集的整体场馆：{{ skipped.join('、') }}</p>
        <p v-if="missing">本次有 {{ missing }} 个时段未获取，已标记为暂无数据。</p>
      </div>
    </main>
    <ApplicationsPanel v-if="auth.authenticated" :key="auth.generation" @cancelled="quotaVersion++" @reconciled="quotaVersion++" />
    <p v-else class="notice">登录个人账号后可查看和撤销自己的待审核申请。</p>
    <footer class="site-footer"><span>上海科技大学 · 校园运动服务</span><span :title="schedule.map(r => r.expression).join(' / ')">{{ countdown }}</span></footer>
  </div>
</template>

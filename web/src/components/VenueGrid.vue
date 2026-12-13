<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { auth, assertIdentity, identityGeneration, isStaleIdentity } from '../auth'

const generation = identityGeneration()
let disposed = false
onBeforeUnmount(() => { disposed = true })
function currentIdentity() { return !disposed && generation === identityGeneration() }
import { cleanName, isPast, relativeDay, shortDate, weekday } from '../time'
import { fetchBookingMeta, fetchBookingQuota, submitBooking } from '../api'
import { slotState } from '../availability'
import { bookingDatePolicy } from '../../../shared/booking-date.mjs'
import { bookingFieldsError } from '../../../shared/booking-fields.mjs'

/** 场馆名 → OA 表单「场馆类型」取值。只有这几个场馆支持在线预约 */
const BOOKABLE = { 羽毛球场: '羽毛球场', 乒乓球场: '乒乓球', 网球场: '网球场', 匹克球场: '匹克球场', 排球场: '排球场' }

const props = defineProps({
  venue: { type: Object, required: true },
  dates: { type: Array, required: true },
  slots: { type: Array, required: true },
  now: { type: Object, required: true },
  quotaVersion: { type: Number, default: 0 },
})

const emit = defineEmits(['booking-confirmed'])
// 不能只比较最终坐标：用户可能 A → B → A。
let selectionVersion = 0

// 只保存选择坐标；场地名和数量始终取自最新快照。
const picked = ref(null) // { date, slot }
const state = (date, slot) => slotState(props.venue, date, slot, props.now)
const isPicked = (date, slot) => picked.value?.date === date && picked.value?.slot === slot
const detail = computed(() => picked.value && state(picked.value.date, picked.value.slot))
const datePolicy = (date) => bookingDatePolicy(date, props.now)
const pickedPolicy = computed(() => picked.value ? datePolicy(picked.value.date) : null)
const days = computed(() => props.dates.map(date => ({
  date,
  policy: datePolicy(date),
  cells: props.slots.map(slot => ({ slot, ...state(date, slot) })),
})))

function pick(date, slot) {
  selectionVersion++
  if (state(date, slot).kind !== 'free') {
    picked.value = null
    target.value = null
    return
  }
  picked.value = isPicked(date, slot) ? null : { date, slot }
  target.value = null
}

// 切换场馆或三日时段范围时，不保留旧坐标和旧场地。
watch(() => props.venue.id, () => {
  selectionVersion++
  picked.value = null
  target.value = null
}, { flush: 'sync' })
watch(() => [props.dates.join(','), props.slots.join(',')], ([dates, slots], previous) => {
  if (!previous || (dates === previous[0] && slots === previous[1])) return
  selectionVersion++
  picked.value = null
  target.value = null
}, { flush: 'sync' })
// 刷新后若已选场地不再空闲，禁止沿用过期的预约目标。
watch(detail, (current) => {
  if (target.value && (current?.kind !== 'free' || !current.courts.includes(target.value))) target.value = null
})

/* ---------------------------------------------------------------- 预约（半自动）
 * 后端单次提交后，以本人 OA 申请单的存在性验证结果；不自动重试。
 */
// 原始名带「室内」前缀（室内乒乓球场），先清洗再查表
const bookingVenue = computed(() => BOOKABLE[cleanName(props.venue.name)] ?? null)
const meta = ref(null)
const form = reactive({ people: 1, personType: '学生', thirdParty: '无', owner: '', phone: '' })
const target = ref(null) // 已选中的场地名
const busy = ref(false)
const feedback = ref('')
// 反馈色调只影响展示，不改变提交与核验规则。
const feedbackTone = computed(() => {
  if (!feedback.value) return ''
  if (feedback.value.startsWith('✅')) return 'success'
  if (feedback.value.startsWith('正在提交')) return 'pending'
  return 'warning'
})
const quota = ref(null) // 今天各场馆类型的限额状态（本地记录）

async function refreshQuota() {
  if (!auth.authenticated || !currentIdentity()) return
  try {
    const result = await fetchBookingQuota()
    if (currentIdentity()) quota.value = result.quota ?? null
  } catch {}
}
watch(() => props.quotaVersion, refreshQuota)

onMounted(async () => {
  if (!auth.authenticated) return
  await refreshQuota()
  if (!currentIdentity()) return
  try {
    const m = await fetchBookingMeta()
    if (currentIdentity()) meta.value = m
    // 联系人默认留空，仅存在当前身份组件内存中，不采用公共或旧账号默认值。
  } catch {}
})

/** 今天该场馆类型是否已用掉限额 */
const quotaUsed = computed(() => {
  if (!bookingVenue.value || !quota.value) return null
  const q = quota.value[bookingVenue.value]
  if (!q?.used) return null
  return q.bookings?.[0] ?? {}
})

function chooseCourt(court) {
  if (!auth.authenticated || !currentIdentity()) return
  selectionVersion++
  target.value = target.value === court ? null : court
}

async function confirmBooking() {
  if (!auth.authenticated || !currentIdentity() || busy.value || !bookingVenue.value || !target.value || !picked.value) return
  if (!pickedPolicy.value?.allowed || isPast(picked.value.date, picked.value.slot, props.now)) {
    feedback.value = pickedPolicy.value?.message || '该时段已过，不能预约'
    return
  }
  if (detail.value?.kind !== 'free' || !detail.value.courts.includes(target.value)) {
    feedback.value = '❌ 该场地已不在最新空闲列表中，请重新选择'
    target.value = null
    return
  }
  const siteId = props.venue.courtIds?.[target.value]
  if (!siteId) {
    feedback.value = `没取到「${target.value}」的场地 id，请等下一次采集完成再试`
    return
  }
  const fieldsError = bookingFieldsError(form)
  if (fieldsError) {
    feedback.value = `❌ ${fieldsError}`
    return
  }
  const context = { venueId: props.venue.id, venueName: props.venue.name,
    bookingVenue: bookingVenue.value, selectionVersion }
  const date = picked.value.date
  const slotLabel = picked.value.slot
  const court = target.value
  const description = `「${context.venueName}」${date} ${slotLabel} ${court}`
  busy.value = true
  feedback.value = `正在提交：${description}…`
  try {
    const res = await submitBooking({
      venue: context.bookingVenue,
      slotLabel,
      date,
      slot: props.slots.indexOf(slotLabel) + 1,
      siteId,
      siteName: court,
      venueId: context.venueId,
      people: form.people,
      personType: form.personType,
      thirdParty: form.thirdParty,
      owner: form.owner,
      phone: form.phone,
    })
    assertIdentity(generation)
    if (!currentIdentity()) return
    if (res.state === 'quota-used') {
      feedback.value = `⚠️ ${description}：${res.message}`
      quota.value = { ...(quota.value ?? {}), [context.bookingVenue]: res.quota }
    } else if (res.state === 'ok' && res.ok) {
      // 父组件在当前快照定位，而非提交时的旧对象或当前展示的另一场馆。
      emit('booking-confirmed', { venueId: context.venueId, date, slotLabel, court, generation })
      feedback.value = `✅ 已提交：${description}${res.requestId ? `（单号 ${res.requestId}）` : ''}。提交成功不代表审批完成，请到 OA「我的请求」查看审批状态`
      if (selectionVersion === context.selectionVersion && props.venue.id === context.venueId) {
        target.value = null
        picked.value = null
      }
      await refreshQuota()
    } else if (res.state === 'failed' || res.state === 'rejected') {
      feedback.value = `❌ ${description}：${res.message || 'OA 明确拒绝了本次提交'}`
    } else {
      const tree = res.verified === 'gone' ? '场地树已不显示该场地，但不能证明本次提交成功。'
        : res.verified === 'still-free' ? '场地树仍显示可约，但不能据此认定提交失败。' : ''
      const message = res.message || res.error || '提交结果无法确认'
      const reminder = /核实|重复提交/.test(message) ? '' : '请到 OA「我的请求」核实，请勿直接重复提交。'
      feedback.value = `⚠️ ${description}：${message}。${tree}${reminder}`
    }
  } catch (err) {
    if (!currentIdentity() || isStaleIdentity(err)) return
    feedback.value = `⚠️ ${description}：提交结果无法确认：${err?.message || err}。请到 OA「我的请求」核实，请勿直接重复提交。`
  } finally {
    if (currentIdentity()) busy.value = false
  }
}
</script>

<template>
  <section class="schedule-panel" aria-labelledby="schedule-title">
    <header class="schedule-heading"><div class="section-heading-main">
      <span class="section-index" aria-hidden="true">02</span>
      <div><p class="section-kicker">{{ venue.name }} · {{ venue.isParent ? '逐场地查询' : '整体场地查询' }}</p>
        <h2 id="schedule-title">三日空闲 · 时段详情</h2></div>
    </div></header>
    <p v-if="venue.uncollected" class="notice">该整体场馆未包含在本次采集范围中。下方「未获取」不代表约满，请前往 OA 查询。</p>
    <div class="schedule-toolbar">
      <div class="legend" aria-label="时段状态图例">
        <span v-for="(label, key) in { available: '可约', full: '约满', past: '已过', error: '未获取', selected: '选中' }"
          :key="key" class="legend-item" :class="`legend-${key}`"><i aria-hidden="true"></i>{{ label }}</span>
      </div><p>选择一格，查看实际空闲场地 ↘</p>
    </div>
    <div class="schedule-grid" :aria-label="`${venue.name}三日时段`">
      <article v-for="day in days" :key="day.date" class="day-column">
        <header class="day-header"><div><span>{{ relativeDay(day.date, now) || weekday(day.date) }}</span><strong>{{ shortDate(day.date) }}</strong></div>
          <span class="day-code" :title="day.policy.message">{{ day.policy.allowed ? `可约 ${day.cells.filter(c => c.kind === 'free').length} 段` : day.policy.reason === 'not-open' ? '尚未开放' : '不可预约' }}</span></header>
        <div class="slots">
          <button v-for="cell in day.cells" :key="cell.slot" type="button" class="slot"
            :class="[`is-${cell.kind}`, { 'is-selected': cell.kind === 'free' && isPicked(day.date, cell.slot) }]"
            :disabled="cell.kind !== 'free'" :aria-pressed="cell.kind === 'free' && isPicked(day.date, cell.slot)"
            :aria-label="`${venue.name} ${day.date} ${cell.slot}，${cell.label}${day.policy.allowed ? '' : '，不可预约'}`"
            @click="pick(day.date, cell.slot)">
            <span class="slot-time">{{ cell.slot.split('-')[0] }}<small>–{{ cell.slot.split('-')[1] }}</small></span>
            <span class="slot-status">{{ cell.label }}</span>
          </button>
        </div>
      </article>
    </div>
    <div class="selection-bar" aria-live="polite" aria-atomic="true">
      <template v-if="picked">
        <div class="selection-summary">
          <span class="selection-kicker">当前查看 · {{ venue.name }}</span>
          <strong class="selection-when">{{ picked.date }} · {{ picked.slot }}</strong>
        </div>
        <div class="booking-area">
          <template v-if="detail?.kind === 'free'">
            <div class="court-picker">
              <p class="court-picker-label">空闲场地</p>
              <div class="courts" role="group" :aria-label="`${picked.date} ${picked.slot} 空闲场地`">
                <button
                  v-for="court in detail.courts"
                  :key="court"
                  type="button"
                  class="court-tag"
                  :class="{ target: target === court, disabled: !auth.authenticated || !bookingVenue || !pickedPolicy.allowed }"
                  :disabled="!auth.authenticated || !bookingVenue || !pickedPolicy.allowed"
                  :aria-pressed="target === court"
                  :title="!pickedPolicy.allowed ? pickedPolicy.message : bookingVenue ? '点选后可预约' : '该场馆暂不支持在线预约'"
                  @click="chooseCourt(court)"
                >{{ court }}</button>
              </div>
            </div>
            <p v-if="!auth.authenticated" class="book-feedback warning">空闲详情可公开查看。预约请先在页首「账号设置」登录个人账号。</p>
            <p v-if="!pickedPolicy.allowed" class="book-feedback warning">{{ pickedPolicy.message }}</p>

            <transition name="fade">
              <div v-if="auth.authenticated && bookingVenue && target" class="book-box">
                <p v-if="quotaUsed" class="quota-warn">
                  ⚠️ 今天已经约过{{ cleanName(venue.name) }}（{{ quotaUsed.date }} {{ quotaUsed.slotLabel || '' }} {{ quotaUsed.siteName || '' }}）。
                  每个场馆类型每人每天只能成功预约 1 次，再提交会被 OA 拒绝。
                </p>
                <div class="book-row">
                  <label>参加人数<input v-model.number="form.people" type="number" min="1" /></label>
                  <label>
                    人员类别
                    <select v-model="form.personType">
                      <option v-for="(v, k) in meta?.personTypes ?? { 学生: '0' }" :key="k" :value="k">{{ k }}</option>
                    </select>
                  </label>
                  <label>
                    第三方
                    <select v-model="form.thirdParty">
                      <option v-for="(v, k) in meta?.thirdParty ?? { 无: '1' }" :key="k" :value="k">{{ k }}</option>
                    </select>
                  </label>
                  <label>现场责任人<input v-model.trim="form.owner" type="text" placeholder="必填" /></label>
                  <label>联系电话<input v-model.trim="form.phone" type="text" placeholder="必填" /></label>
                </div>
                <div class="book-actions">
                  <button type="button" class="btn-primary" :disabled="busy || !!quotaUsed || !pickedPolicy.allowed || isPast(picked.date, picked.slot, now)" @click="confirmBooking">
                    {{ busy ? '提交中…' : `确认预约 ${target}` }}
                  </button>
                  <span class="book-tip">以 OA 明确结果为准，场地树仅作补充核验</span>
                </div>
              </div>
            </transition>
          </template>
          <p v-else class="book-feedback warning">该时段现为「{{ detail?.label }}」，请重新选择。</p>
        </div>
      </template>
      <div v-else class="selection-empty">
        <strong>选择有空闲场地的时段，查看具体场地</strong>
        <span>数量为该时段实际空闲场地数，不代表预约成功。</span>
      </div>
      <p v-if="feedback" class="book-feedback" :class="feedbackTone" role="status">{{ feedback }}</p>
      <p v-if="!(bookingVenue && target)" class="selection-note">以 OA 明确结果为准，不自动重复提交</p>
    </div>
  </section>
</template>

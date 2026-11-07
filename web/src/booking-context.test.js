import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse, compileScript } from '@vue/compiler-sfc'
import { createRenderer, nextTick } from 'vue'

// Compile the real SFC setup code; no network, browser storage or .env is used.
const apiUrl = `data:text/javascript,${encodeURIComponent(`
  export const fetchSnapshot = (...args) => globalThis.bookingContextApi.fetchSnapshot(...args)
  export const fetchBookingMeta = (...args) => globalThis.bookingContextApi.fetchBookingMeta(...args)
  export const fetchBookingQuota = (...args) => globalThis.bookingContextApi.fetchBookingQuota(...args)
  export const submitBooking = (...args) => globalThis.bookingContextApi.submitBooking(...args)
`)}`
const authUrl = `data:text/javascript,${encodeURIComponent(`
  import { reactive } from ${JSON.stringify(import.meta.resolve('vue'))}
  export const auth = reactive({ authenticated: true, user: { account: 'offline' }, generation: 0, ready: true })
  export const identityGeneration = () => auth.generation
  export const assertIdentity = generation => { if (generation !== auth.generation) throw new Error('stale') }
  export const isStaleIdentity = () => false
  export const startAuthSync = () => () => {}
`)}`
const stubUrl = 'data:text/javascript,export default { render() { return null } }'
async function compile(path, { inlineTemplate = false, expose = '', gridUrl } = {}) {
  let source = readFileSync(new URL(path, import.meta.url), 'utf8')
  if (expose) source = source.replace('</script>', `defineExpose({ ${expose} })\n</script>`)
  const { descriptor } = parse(source)
  let code = compileScript(descriptor, { id: path, inlineTemplate }).content
  code = code.replace(/from (['"])([^'"]+)\1/g, (match, quote, spec) => {
    let resolved
    if (spec === 'vue') resolved = import.meta.resolve('vue')
    else if (spec.endsWith('/api')) resolved = apiUrl
    else if (spec.endsWith('/auth')) resolved = authUrl
    else if (spec.endsWith('VenueGrid.vue')) resolved = gridUrl
    else if (spec.endsWith('.vue')) resolved = stubUrl
    else resolved = new URL(/\.(js|mjs)$/.test(spec) ? spec : `${spec}.js`, new URL(path, import.meta.url)).href
    return `from ${JSON.stringify(resolved)}`
  })
  return `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`
}

// Minimal host: App's real template passes reactive props and handles the real emit.
const node = () => ({ children: [], parent: null })
const renderer = createRenderer({
  createElement: node, createText: node, createComment: node,
  insertStaticContent(content, parent) {
    const n = node(); n.parent = parent; parent.children.push(n); return [n, n]
  },
  setText() {}, setElementText() {}, patchProp() {},
  parentNode: n => n.parent,
  nextSibling(n) { return n.parent?.children[n.parent.children.indexOf(n) + 1] ?? null },
  insert(n, parent, anchor = null) {
    if (n.parent) n.parent.children.splice(n.parent.children.indexOf(n), 1)
    n.parent = parent
    const index = anchor ? parent.children.indexOf(anchor) : -1
    if (index < 0) parent.children.push(n)
    else parent.children.splice(index, 0, n)
  },
  remove(n) { if (n.parent) n.parent.children = n.parent.children.filter(child => child !== n) },
})
const date = '2026-11-06'
const slots = ['11:00-12:00', '12:00-13:00']
function snapshot() {
  return { status: 'ok', data: { dates: [date], slots, venues: [
    ['A', '羽毛球场'], ['B', '乒乓球场'],
  ].map(([id, name]) => ({ id, name, isParent: true,
    courtIds: { '同名场地': `${id}-1`, '另一场地': `${id}-2` },
    availability: { [date]: Object.fromEntries(slots.map(slot => [slot, ['同名场地', '另一场地']])) },
  })) } }
}
let gridState
const gridUrl = await compile('./components/VenueGrid.vue')
const { default: Grid } = await import(gridUrl)
// No DOM needed: keep setup watchers and lifecycle fully active, inspect reactive state.
Grid.render = function () { gridState = this.$.setupState; return null }
const appUrl = await compile('./App.vue', {
  inlineTemplate: true, gridUrl, expose: 'data, now, selected, selectedSport, load',
})
const { default: App } = await import(appUrl)
async function fixture(t, { guest = false } = {}) {
  const { auth } = await import(authUrl)
  auth.generation = 0
  auth.authenticated = !guest
  auth.user = guest ? null : { account: 'offline' }
  let resolve, reject
  const pending = new Promise((yes, no) => { resolve = yes; reject = no })
  const calls = []
  const personalReads = []
  globalThis.bookingContextApi = {
    fetchSnapshot: async () => snapshot(),
    fetchBookingMeta: async () => { personalReads.push('meta'); return { defaults: { owner: '公共联系人', phone: '13800138000' } } },
    fetchBookingQuota: async () => { personalReads.push('quota'); return { quota: {} } },
    submitBooking: payload => { calls.push(payload); return pending },
  }
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem() {} } })
  const app = renderer.createApp(App)
  const vm = app.mount(node())
  t.after(() => {
    app.unmount()
    delete globalThis.bookingContextApi
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage)
    else delete globalThis.localStorage
  })
  await settle()
  vm.now = { date, hm: '10:00' }
  await nextTick()
  const select = async (venue) => {
    vm.selectedSport = venue === 'A' ? 'badminton' : 'table-tennis'
    vm.selected = venue
    await nextTick()
  }
  const choose = (slot = slots[0], court = '同名场地') => {
    gridState.pick(date, slot)
    gridState.chooseCourt(court)
  }
  choose()
  gridState.form.owner = '测试'
  gridState.form.phone = '13800138000'
  return { vm, select, choose, calls, personalReads, auth, resolve, reject, state: () => gridState,
    courts: (id, slot = slots[0]) => vm.data.venues.find(v => v.id === id).availability[date][slot] }
}
async function settle() { for (let i = 0; i < 8; i++) { await Promise.resolve(); await nextTick() } }

test('delayed success updates A in the replacement snapshot, preserves B selection and names A', async t => {
  const f = await fixture(t)
  const oldData = f.vm.data
  const request = f.state().confirmBooking()
  await f.state().confirmBooking() // function-level re-entry, not just disabled button
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].venueId, 'A')
  await f.select('B')
  f.choose()
  await f.vm.load() // real App load replaces the snapshot while request is pending
  await nextTick()
  assert.notEqual(f.vm.data, oldData)
  f.resolve({ state: 'ok', ok: true, requestId: 'offline-test' })
  await request
  await nextTick()
  assert.deepEqual([...f.courts('A')], ['另一场地'])
  assert.deepEqual([...f.courts('B')], ['同名场地', '另一场地'])
  assert.deepEqual([...oldData.venues[0].availability[date][slots[0]]], ['同名场地', '另一场地'])
  assert.equal(f.state().target, '同名场地')
  assert.equal(f.state().picked.slot, slots[0])
  assert.match(f.state().feedback, /✅ 已提交：「羽毛球场」/)
  await f.select('A')
  assert.match(f.state().feedback, /offline-test/)
})

test('quota-used belongs only to submitted A, not the currently displayed B', async t => {
  const f = await fixture(t)
  const request = f.state().confirmBooking()
  await f.select('B')
  f.choose()
  f.resolve({ state: 'quota-used', message: '今日限额已用', quota: { used: true, bookings: [{ date }] } })
  await request
  assert.equal(f.state().quota['羽毛球场'].used, true)
  assert.equal(f.state().quota['乒乓球'], undefined)
  assert.equal(f.state().quotaUsed, null)
  assert.equal(f.state().target, '同名场地')
  assert.match(f.state().feedback, /「羽毛球场」.*今日限额已用/)
  await f.select('A')
  assert.equal(f.state().quotaUsed.date, date)
})

test('ordinary success clears only its unchanged selection', async t => {
  const f = await fixture(t)
  const request = f.state().confirmBooking()
  f.resolve({ state: 'ok', ok: true })
  await request
  assert.equal(f.state().picked, null)
  assert.equal(f.state().target, null)
  assert.deepEqual([...f.courts('A')], ['另一场地'])
  assert.match(f.state().feedback, /✅.*羽毛球场/)
})

for (const change of ['court', 'slot', 'A-B-A']) {
  test(`success preserves later selection: ${change}`, async t => {
    const f = await fixture(t)
    const request = f.state().confirmBooking()
    if (change === 'court') f.state().chooseCourt('另一场地')
    else {
      if (change === 'A-B-A') { await f.select('B'); await f.select('A') }
      f.choose(slots[1])
    }
    f.resolve({ state: 'ok', ok: true })
    await request
    await nextTick()
    assert.equal(f.state().target, change === 'court' ? '另一场地' : '同名场地')
    assert.equal(f.state().picked.slot, change === 'court' ? slots[0] : slots[1])
  })
}

test('A-B-A with identical coordinates keeps the new viewed slot, invalidating only the now-booked court', async t => {
  const f = await fixture(t)
  const request = f.state().confirmBooking()
  await f.select('B')
  await f.select('A')
  f.choose()
  f.resolve({ state: 'ok', ok: true })
  await request
  await nextTick()
  assert.equal(f.state().picked.date, date)
  assert.equal(f.state().picked.slot, slots[0])
  // Existing availability watcher must still reject a court that is no longer free.
  assert.equal(f.state().target, null)
  assert.deepEqual([...f.state().detail.courts], ['另一场地'])
})

test('guest can inspect public slots but performs zero meta/quota/submit requests', async t => {
  const f = await fixture(t, { guest: true })
  assert.deepEqual(f.personalReads, [])
  assert.equal(f.state().detail.kind, 'free')
  assert.equal(f.state().target, null)
  await f.state().confirmBooking()
  assert.equal(f.calls.length, 0)
})

for (const outcome of ['ok', 'throw']) test(`A submit followed by B identity ignores late ${outcome} without bookingConfirmed`, async t => {
  const f = await fixture(t)
  const oldState = f.state()
  const request = oldState.confirmBooking()
  assert.equal(f.calls.length, 1)
  f.auth.generation++
  f.auth.user = { account: 'B' }
  await settle()
  const nextState = f.state()
  assert.notEqual(nextState, oldState)
  assert.equal(nextState.picked, null)
  assert.equal(nextState.target, null)
  assert.equal(nextState.form.owner, '')
  assert.equal(nextState.form.phone, '')
  assert.equal(nextState.feedback, '')
  if (outcome === 'ok') f.resolve({ ok: true, state: 'ok' })
  else f.reject(new Error('late A network error'))
  await request
  await settle()
  assert.deepEqual([...f.courts('A')], ['同名场地', '另一场地'])
  assert.equal(nextState.feedback, '')
  assert.equal(nextState.picked, null)
})

for (const result of ['failed', 'unknown', 'throw']) {
  test(`cross-venue ${result} remains visible with original venue and preserves B`, async t => {
    const f = await fixture(t)
    const request = f.state().confirmBooking()
    await f.select('B')
    f.choose()
    if (result === 'throw') f.reject(new Error('离线模拟断线'))
    else f.resolve({ state: result, message: '离线模拟结果' })
    await request
    assert.match(f.state().feedback, /「羽毛球场」/)
    assert.match(f.state().feedback, result === 'failed' ? /❌/ : /⚠️.*核实/)
    assert.equal(f.state().target, '同名场地')
    assert.equal(f.state().busy, false)
    assert.deepEqual([...f.courts('A')], ['同名场地', '另一场地'])
    f.state().chooseCourt('另一场地')
    assert.match(f.state().feedback, /「羽毛球场」/)
  })
}

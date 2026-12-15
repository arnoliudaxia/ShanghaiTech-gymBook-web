import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseDuration, startScheduler } from '../src/scheduler.js'

const cronFile = fileURLToPath(new URL('../../cron.txt', import.meta.url))
const originalRule = '* * * * *'

test('parseDuration treats bare numbers as seconds and explicit units consistently', () => {
  assert.equal(parseDuration('600'), 600)
  assert.equal(parseDuration('15'), 15)
  assert.equal(parseDuration('15m'), 900)
  assert.equal(parseDuration('2h'), 7200)
  assert.throws(() => parseDuration(''), /无法解析刷新间隔/)
})

// 全部 I/O 与 timeout 均为内存替身；保留已取消回调以模拟已经进入事件队列的旧任务。
function setup(t, handler) {
  for (const key of ['CRON_DISABLED', 'CRON_EXPR', 'REFRESH_INTERVAL']) {
    const previous = process.env[key]
    delete process.env[key]
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
  }
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-06-01T00:00:00Z').getTime() })
  t.mock.method(globalThis, 'fetch', () => { throw new Error('Network forbidden in offline test') })
  let text = originalRule
  let reads = 0
  let watcher
  let unwatches = 0
  const pending = new Set()
  const logs = []
  t.mock.method(fs, 'readFileSync', (path, encoding) => {
    assert.equal(path, cronFile, 'must not read .env or any other file')
    assert.equal(encoding, 'utf8')
    reads++
    return text
  })
  t.mock.method(fs, 'watchFile', (path, options, listener) => {
    assert.equal(path, cronFile)
    assert.equal(options.interval, 2000)
    watcher = listener
  })
  t.mock.method(fs, 'unwatchFile', (path, listener) => {
    assert.equal(path, cronFile)
    assert.equal(listener, watcher)
    unwatches++
  })
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    const timer = { callback, delay, unref() {} }
    pending.add(timer)
    return timer
  })
  t.mock.method(globalThis, 'clearTimeout', (timer) => pending.delete(timer))
  const scheduler = startScheduler({ handler, onLog: (message) => logs.push(message) })
  t.after(() => scheduler.stop())
  const fire = (timer) => {
    assert.ok(timer, 'expected a timer')
    pending.delete(timer)
    return timer.callback()
  }
  const notify = (nextText) => {
    text = nextText
    watcher()
    return [...pending].find((timer) => timer.delay === 300)
  }
  return {
    scheduler, pending, logs, fire, notify,
    reload(nextText) { return fire(notify(nextText)) },
    get reads() { return reads },
    get unwatches() { return unwatches },
  }
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

test('reload deleting a running rule cannot resurrect it when its handler finishes', async (t) => {
  const work = deferred()
  let calls = 0
  const h = setup(t, () => { calls++; return work.promise })
  const rules = h.scheduler.rules
  const old = rules[0]
  const completion = h.fire(old.timer)
  assert.equal(old.running, true)
  h.reload('# all rules removed')
  assert.equal(h.scheduler.rules, rules, 'public rules array keeps its identity')
  assert.deepEqual(h.scheduler.describe(), [])
  assert.equal(h.pending.size, 0)
  work.resolve()
  await completion
  assert.equal(old.running, false)
  assert.equal(calls, 1)
  assert.equal(h.pending.size, 0)
})

for (const replacement of ['*/5 * * * *', originalRule]) {
  test(`reload replacing a running rule (${replacement}) only schedules the new generation`, async (t) => {
    const work = deferred()
    const calls = []
    const h = setup(t, (rule) => { calls.push(rule); return calls.length === 1 ? work.promise : undefined })
    const old = h.scheduler.rules[0]
    const completion = h.fire(old.timer)
    h.reload(replacement)
    const fresh = h.scheduler.rules[0]
    assert.notEqual(fresh, old)
    assert.equal(fresh.expression, replacement)
    const timer = fresh.timer
    assert.deepEqual([...h.pending], [timer])
    work.resolve()
    await completion
    assert.deepEqual([...h.pending], [timer], 'old handler completion must not add a timer')
    await h.fire(timer)
    assert.deepEqual(calls, [old, fresh])
    assert.equal(h.pending.size, 1, 'new generation continues normally')
  })
}

for (const fails of [false, true]) {
  test(`stop during a running handler prevents rearm after ${fails ? 'failure' : 'success'}`, async (t) => {
    const work = deferred()
    const h = setup(t, () => work.promise)
    const old = h.scheduler.rules[0]
    const completion = h.fire(old.timer)
    h.scheduler.stop()
    h.scheduler.stop()
    assert.equal(h.unwatches, 1, 'stop is idempotent')
    if (fails) work.reject(new Error('expected failure'))
    else work.resolve()
    await completion
    assert.equal(old.running, false)
    assert.equal(h.pending.size, 0)
  })
}

test('stop cancels pending reload and rejects queued reload / watcher / cron callbacks', async (t) => {
  let calls = 0
  const h = setup(t, () => { calls++ })
  const oldTimer = h.scheduler.rules[0].timer
  const reloadTimer = h.notify('*/5 * * * *')
  assert.equal(h.notify('*/10 * * * *'), reloadTimer, 'watch events are debounced')
  assert.equal(h.pending.size, 2)
  h.scheduler.stop()
  assert.equal(h.pending.size, 0)
  // 即使 clearTimeout / unwatchFile 时回调已入队，也必须无副作用。
  await h.fire(reloadTimer)
  await h.fire(oldTimer)
  assert.equal(h.notify(originalRule), undefined)
  assert.equal(h.reads, 1)
  assert.equal(calls, 0)
  assert.equal(h.pending.size, 0)
})

test('queued old cron callbacks cannot execute after successful reload', async (t) => {
  const calls = []
  const h = setup(t, (rule) => { calls.push(rule) })
  const oldTimer = h.scheduler.rules[0].timer
  h.reload('*/5 * * * *')
  const freshTimer = h.scheduler.rules[0].timer
  await h.fire(oldTimer)
  assert.deepEqual(calls, [])
  assert.deepEqual([...h.pending], [freshTimer])
  await h.fire(freshTimer)
  assert.equal(calls.length, 1)
  assert.equal(h.pending.size, 1)
})

test('invalid reload preserves existing idle rules, timers and next run without duplication', async (t) => {
  let calls = 0
  const h = setup(t, () => { calls++ })
  const old = h.scheduler.rules[0]
  const timer = old.timer
  const nextRunAt = old.nextRunAt
  // 第一条合法、第二条非法：不能部分装载。
  h.reload('*/5 * * * *\nnot a valid cron rule')
  h.reload('invalid')
  assert.equal(h.scheduler.rules[0], old)
  assert.equal(old.timer, timer)
  assert.equal(old.nextRunAt, nextRunAt)
  assert.deepEqual([...h.pending], [timer])
  assert.ok(h.logs.some((message) => message.includes('保持原规则')))
  await h.fire(timer)
  assert.equal(calls, 1)
  assert.equal(h.pending.size, 1)
})

// refresh() 失败时返回 { status:'error' } 而不是抛错；调度器必须据此记「刷新失败」，
// 否则生产日志只会出现「刷新完成」，失败被彻底隐没（真实事故：MYUSERNAME 未配置）。
for (const outcome of [
  { status: 'error', errorClass: 'unconfigured', error: '未配置 MYUSERNAME / PASSWORD' },
  { status: 'error' },
  { status: 'ready' },
]) {
  const label = outcome.status === 'error' ? `error ${outcome.errorClass ?? '(无分类)'}` : 'ready'
  test(`a handler reporting ${label} is logged as ${outcome.status === 'error' ? 'failure' : 'success'}`, async (t) => {
    const h = setup(t, () => outcome)
    const timer = h.scheduler.rules[0].timer
    await h.fire(timer)
    const line = h.logs.find((message) => message.includes('刷新'))
    assert.ok(line, 'handler completion must always be logged')
    if (outcome.status === 'error') {
      assert.match(line, /刷新失败/)
      assert.doesNotMatch(line, /刷新完成/)
      assert.match(line, new RegExp(outcome.errorClass ?? 'unknown'), '失败日志必须带稳定分类码')
      if (outcome.error) assert.ok(line.includes(outcome.error), '自造文案应原样带出便于排查')
    } else {
      assert.match(line, /刷新完成/)
      assert.doesNotMatch(line, /刷新失败/)
    }
    assert.equal(h.pending.size, 1, '失败也必须重新挂载下一轮')
  })
}

test('a throwing handler is still logged as failure and rearmed', async (t) => {
  const h = setup(t, () => { throw new Error('scheduler upstream exploded') })
  const timer = h.scheduler.rules[0].timer
  await h.fire(timer)
  const line = h.logs.find((message) => message.includes('刷新失败'))
  assert.ok(line)
  assert.doesNotMatch(line, /刷新完成/)
  assert.equal(h.pending.size, 1)
})

test('invalid reload during a handler does not arm a second timer or invalidate its completion', async (t) => {
  const work = deferred()
  let calls = 0
  const h = setup(t, () => { calls++; return work.promise })
  const old = h.scheduler.rules[0]
  const completion = h.fire(old.timer)
  h.reload('invalid')
  h.reload('60 * * * *')
  assert.equal(h.scheduler.rules[0], old)
  assert.equal(old.running, true)
  assert.equal(h.pending.size, 0, 'only the running handler may rearm this rule')
  work.resolve()
  await completion
  assert.equal(calls, 1)
  assert.equal(old.running, false)
  assert.deepEqual([...h.pending], [old.timer])
})

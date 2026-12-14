/**
 * 采集失败归类与脱敏。
 *
 * 背景：state.error 曾经直接存 err?.message，虽然经 public-dto.js 换成固定句子后不会
 * 进入 HTTP，但 refresh.js CLI 会把它原样打印，且与登录审计「只记稳定分类码」的原则不一致。
 * 现在只有本模块用 refreshFailure() 自造的错误文案可以外露，其余一律归类成固定中文。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { refreshErrorClass, refreshErrorText, refreshFailure } from '../src/refresh-error.js'

const SENSITIVE = ['PASSWORD=secret', 'gymbook_session=abc', 'cookie: shkjdx_session=xyz', 'https://internal.example/oa?t=1']

test('self-made failures keep their message so operators can act on exact counts', () => {
  const err = refreshFailure('采集失败过多（33/165），已保留上次快照', 'too_many_missing')
  assert.equal(refreshErrorClass(err), 'too_many_missing')
  assert.equal(refreshErrorText(err), '采集失败过多（33/165），已保留上次快照')
})

test('an unexpected error never leaks its message, not even its type name', () => {
  for (const leaked of SENSITIVE) {
    for (const err of [new Error(leaked), new TypeError(leaked), { message: leaked }, leaked]) {
      const text = refreshErrorText(err)
      assert.equal(text, '采集过程中出现未预期错误，本轮采集已放弃，保留上次快照；详情见服务端日志')
      for (const secret of SENSITIVE) assert.ok(!text.includes(secret))
      assert.equal(refreshErrorClass(err), 'unexpected')
    }
  }
})

test('only refreshFailure can produce a passthrough message; imitations are rejected', () => {
  // SELF 是模块私有 Symbol，外部无法伪造；带同样字段的对象仍走默认分支。
  const imitation = Object.assign(new Error('PASSWORD=secret'), { code: 'unconfigured' })
  assert.equal(refreshErrorClass(imitation), 'unexpected')
  assert.doesNotMatch(refreshErrorText(imitation), /PASSWORD/)

  const real = refreshFailure('未配置 MYUSERNAME / PASSWORD', 'unconfigured')
  assert.equal(refreshErrorClass(real), 'unconfigured')
  assert.equal(refreshErrorText(real), '未配置 MYUSERNAME / PASSWORD')
})

test('upstream and runtime failures map to a fixed, stable classification', async () => {
  const { AuthLostError, CaptchaRequiredError, LoginError } = await import('../src/oa.js')
  const cases = [
    [new CaptchaRequiredError(), 'captcha_required', /验证码/],
    [new AuthLostError('shkjdx_session 已失效或过期'), 'auth_lost', /登录态失效/],
    [new LoginError('OA 入口未重定向，状态码 500'), 'login_failed', /登录失败/],
    [Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }), 'timeout', /超时/],
    [Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }), 'timeout', /超时/],
    [new TypeError('fetch failed'), 'network', /无法连接 OA/],
  ]
  for (const [err, code, pattern] of cases) {
    assert.equal(refreshErrorClass(err), code)
    assert.match(refreshErrorText(err), pattern)
    // 归类后不得回显上游原文（状态码属于可枚举数字，但主机名/路径绝不允许出现）。
    assert.ok(!refreshErrorText(err).includes(err.message), 'must not echo the raw upstream message')
  }
})

test('every classification yields a non-empty Chinese sentence suitable for operators', () => {
  const samples = [new Error('x'), new TypeError('fetch failed'), Object.assign(new Error(''), { name: 'TimeoutError' }), null, undefined, 42]
  for (const err of samples) {
    const text = refreshErrorText(err)
    assert.ok(typeof text === 'string' && text.length > 10, `missing text for ${String(err)}`)
    assert.match(text, /[\u4e00-\u9fa5]/, 'operator-facing text must be Chinese')
  }
})

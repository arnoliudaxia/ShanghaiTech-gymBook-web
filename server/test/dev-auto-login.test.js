import test from 'node:test'
import assert from 'node:assert/strict'
import { createDevAutoLogin } from '../src/dev-auto-login.js'

const env = { MYUSERNAME: '  2024134022  ', PASSWORD: 'pw-from-env' }

test('auto login is off by default and only explicit opt-in enables it', () => {
  const off = createDevAutoLogin({ env })
  assert.equal(off.enabled, false)
  assert.equal(off.available, false)
  assert.equal(off.credentials(), null)

  const on = createDevAutoLogin({ env, enabled: true })
  assert.equal(on.enabled, true)
  assert.equal(on.available, true)
  assert.equal(on.configured, true)
})

test('production always disables auto login, even when explicitly requested', () => {
  const prod = createDevAutoLogin({ env, production: true, enabled: true })
  assert.equal(prod.enabled, false)
  assert.equal(prod.available, false)
  assert.equal(prod.credentials(), null, 'production must never hand out env credentials')
})

test('missing or blank credentials keep the endpoint unavailable', () => {
  for (const partial of [{}, { MYUSERNAME: 'a' }, { PASSWORD: 'b' }, { MYUSERNAME: '   ', PASSWORD: 'b' }]) {
    const dev = createDevAutoLogin({ env: partial, enabled: true })
    assert.equal(dev.configured, false)
    assert.equal(dev.available, false)
    assert.equal(dev.credentials(), null)
  }
})

test('credentials are trimmed for the account and never derived from other keys', () => {
  const dev = createDevAutoLogin({ env, enabled: true })
  const credentials = dev.credentials()
  assert.equal(credentials.username, '2024134022', 'username is trimmed like manual login')
  assert.equal(credentials.password, 'pw-from-env', 'password is passed through verbatim')
  // 不得把 PASSWORD 之外的敏感值（如采集器别的变量）夹带进来。
  assert.deepEqual(Object.keys(credentials).sort(), ['password', 'username'])
})

test('the returned credentials are a copy, so callers cannot mutate the source env', () => {
  const source = { ...env }
  const dev = createDevAutoLogin({ env: source, enabled: true })
  const first = dev.credentials()
  first.username = 'attacker'
  assert.equal(dev.credentials().username, '2024134022')
  assert.equal(source.MYUSERNAME, '  2024134022  ', 'original env object stays untouched')
})

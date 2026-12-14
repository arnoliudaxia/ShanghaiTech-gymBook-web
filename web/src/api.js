import { auth, assertIdentity, csrf, expireSession, identityChanged, identityGeneration, refreshSession, StaleIdentityError, isStaleIdentity, clearMutationWarning, warnUnconfirmedMutation } from './auth.js'

export async function fetchSnapshot(signal) {
  const response = await fetch('/api/availability', { signal, credentials: 'same-origin' })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

/** 所有个人请求检查 cookie 对应身份；不重试任何业务请求（尤其 mutation）。 */
async function personalRequest(url, body) {
  // 写操作一旦发出，结果可能再也要不回来：身份变化让本页丢弃结果时，
  // 必须让用户知道这次动作可能已经到达 OA，去 OA 核实，而不是当作失败重试。
  const writing = body !== undefined
  const discard = () => { if (writing) warnUnconfirmedMutation() }
  const generation = identityGeneration()
  try {
    await refreshSession()
    assertIdentity(generation)
    if (!auth.authenticated) throw new Error('请先在账号设置中登录个人账号')
    // 预检和业务请求之间 cookie 仍可能被其他标签页切换，必须绑定服务端版本。
    const sessionVersion = auth.sessionVersion
    const rejectIdentity = () => {
      identityChanged(generation)
      discard()
      throw new StaleIdentityError()
    }
    const response = await fetch(url, {
      credentials: 'same-origin', cache: 'no-store',
      headers: {
        'X-Session-Version': sessionVersion,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() }),
      },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    })
    assertIdentity(generation)
    const responseVersion = response.headers?.get('X-Session-Version')
    // 缺头同样 fail closed；401 留待区分本站失效与上游错误。
    if (response.status !== 401 && responseVersion !== sessionVersion) rejectIdentity()
    let result
    try { result = await response.json() } catch (error) {
      assertIdentity(generation)
      if (responseVersion !== sessionVersion) rejectIdentity()
      throw error
    }
    assertIdentity(generation)
    // 仅本站明确失效才清理身份；上游 OA 401 不代表本站退出。
    if (response.status === 401 && result.code === 'AUTH_REQUIRED') {
      expireSession(generation)
      discard()
      throw new Error('本站登录已失效，请重新登录；操作不会自动重试')
    }
    if (responseVersion !== sessionVersion || result.code === 'IDENTITY_CHANGED') rejectIdentity()
    // 本次写操作拿到了确定结果，之前那条「结果无法确认」的提示已经过时。
    if (writing) clearMutationWarning()
    return { ...result, ok: response.ok && result?.ok === true, httpStatus: response.status }
  } catch (error) {
    // assertIdentity 在这里可能再次抛出 StaleIdentityError；先记下这次可能已发出的写操作。
    if (isStaleIdentity(error)) discard()
    assertIdentity(generation)
    throw error
  }
}
export const fetchApplications = () => personalRequest('/api/applications')
export const cancelApplication = id => personalRequest(`/api/applications/${encodeURIComponent(id)}/cancel`, { confirm: true })
export const fetchBookingQuota = () => personalRequest('/api/booking/quota')
export const fetchBookingMeta = () => personalRequest('/api/booking/meta')
export const submitBooking = body => personalRequest('/api/booking/submit', body)
export const prepareBooking = body => personalRequest('/api/booking/prepare', body)

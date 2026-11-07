import { loginOa, AuthLostError } from './oa.js'
import { createOaReadonlyFetch, createSessionRecovery, isSafeOaReadonlyUrl } from './oa-readonly.js'
import { createPortalClient, createPortalAuth, createMemoryPortalStore, provisionPortal } from './portal.js'
import { createBookingService, BookingError } from './booking.js'
import { createAccountStore, normalizeAccount } from './account-store.js'
import { createCancellationService } from './cancellation.js'
import { createApplicationQuery } from './applications-query.js'

const OA = 'https://oa.shanghaitech.edu.cn'

/** A context belongs to one web session; only non-secret account records and locks
 * are shared. Test dependencies must be server-owned, never populated from HTTP input. */
export async function createPersonalContext({ username, password, assertActive = () => {},
  fetchImpl = globalThis.fetch, loginOaImpl = loginOa, provisionPortalImpl = provisionPortal,
  accountStoreFactory = createAccountStore, accountStoreRoot, now = Date.now } = {}) {
  let credentials = { username: normalizeAccount(username), password }
  if (!credentials.username || !password) throw new Error('请先通过网页个人登录')
  username = undefined; password = undefined
  let disposed = false
  const active = () => { if (disposed) throw new Error('Personal session disposed'); assertActive() }
  const session = { cookie: null, logins: 0 }
  const portalStore = createMemoryPortalStore()
  const dispose = () => { disposed = true; credentials = null; session.cookie = null; portalStore.clear() }
  const login = async () => {
    active()
    const cookie = await loginOaImpl(credentials.username, credentials.password, { fetchImpl, assertActive: active })
    active()
    return cookie
  }
  const recovery = createSessionRecovery({ session, login, now })
  const ensureSession = async () => { active(); const cookie = await recovery.ensureSession(); active(); return cookie }
  const readonly = createOaReadonlyFetch({ ...recovery, ensureSession, fetch: fetchImpl })
  const oaReadonlyFetch = async (...args) => { active(); const result = await readonly(...args); active(); return result }
  const authenticatePortal = async () => {
    active()
    const state = await provisionPortalImpl({ username: credentials.username, password: credentials.password,
      fetchImpl, assertActive: active })
    active()
    if (normalizeAccount(state?.account) !== credentials.username) throw new Error('Portal authenticated account mismatch')
    portalStore.set(state)
  }
  const portalAuth = createPortalAuth({ authenticate: authenticatePortal, now })
  try {
    active()
    await ensureSession()
    await portalAuth.refresh()
    const portal = createPortalClient({ store: portalStore, auth: portalAuth, expectedAccount: credentials.username, assertActive: active, fetchImpl })
    const user = await portal.getLoginUser()
    const account = normalizeAccount(user.userAccount)
    if (account !== credentials.username) throw new Error('Portal authenticated account mismatch')
    // Both login and an actual fresh OA form must succeed before exposing identity.
    const store = accountStoreFactory({ account, ...(accountStoreRoot ? { root: accountStoreRoot } : {}) })
    let applicantId
    const transport = async (url, init = {}) => {
      const u = new URL(url)
      if (u.origin !== OA || u.username || u.password || u.hash) throw new Error('Unsafe personal OA destination')
      const method = (init.method || 'GET').toUpperCase()
      if (method === 'GET' && isSafeOaReadonlyUrl(url)) return oaReadonlyFetch(url)
      if (!((method === 'POST' && u.pathname === '/workflow/request/RequestOperation.jsp' && !u.search) ||
        (method === 'GET' && u.pathname === '/workflow/workflow/wfFunctionManageLink.jsp'))) throw new Error('Unsafe personal OA mutation')
      const cookie = await ensureSession()
      active() // Immediately before the only network mutation; never retry it.
      const headers = new Headers(init.headers)
      headers.set('cookie', `shkjdx_session=${cookie}`)
      const res = await fetchImpl(url, { ...init, headers, redirect: 'manual', signal: AbortSignal.timeout(30000) })
      const text = await res.text()
      return { res, text, status: res.status, url: res.url || url, location: res.headers.get('location') || '' }
    }
    const core = createBookingService({ ...store, ensureSession, oaReadonlyFetch, transport, assertActive: active })
    const form = await core.fetchFormFields()
    applicantId = String(form.fields.field31876)
    if (!/^[1-9]\d*$/.test(applicantId)) throw new AuthLostError('OA applicant identity unavailable')
    const getOwnApplicantId = async () => {
      active()
      const current = await core.fetchFormFields()
      if (String(current.fields.field31876) !== applicantId) throw new AuthLostError('OA applicant identity changed')
      return applicantId
    }
    const listPendingApplications = async () => { active(); return portal.listPendingApplications() }
    const booking = {
      async fetchFormFields() {
        active()
        const result = await core.fetchFormFields()
        if (String(result.fields.field31876) !== applicantId) throw new AuthLostError('OA applicant identity changed')
        const { cookie, ...safe } = result
        return safe
      },
      async prepareBooking(options) {
        active()
        const plan = await core.prepareBooking(options)
        if (String(plan.payload.field31876) !== applicantId) throw new AuthLostError('OA applicant identity changed')
        return plan
      },
      async submitBooking(payload) {
        active()
        if (String(payload?.field31876) !== applicantId) throw new BookingError('申请人不匹配')
        // Do not fetch another blank form here: it can invalidate the prepared
        // anti-replay token. Credentials/account are immutable for this context.
        return core.submitBooking(payload)
      },
      listBookings() { active(); return store.listBookings() },
      quotaOf(venueType) { active(); return core.quotaOf(venueType) },
      recordBooking(entry) { active(); return store.recordBooking(entry) },
      markBookingCancellation(id, result) { active(); return store.markBookingCancellation(id, result) },
    }
    const cancellation = createCancellationService({ listPendingApplications, getOwnApplicantId,
      transport, journal: store.journal, persist: store.markBookingCancellation, lock: store.lock, assertActive: active })
    const listApplicationsForDisplay = createApplicationQuery({ listPendingApplications, getOwnApplicantId,
      get: url => oaReadonlyFetch(url), onDeleted: task => { active(); return store.markBookingCancellation(task.requestId, { state: 'cancelled' }) } })
    active()
    return { account, booking, listPendingApplications, listApplicationsForDisplay,
      cancelApplication: task => { active(); return cancellation.cancelApplication(task) }, dispose }
  } catch (error) { dispose(); throw error }
}

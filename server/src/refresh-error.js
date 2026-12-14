/**
 * 采集失败的归类与脱敏（纯模块，无 I/O，便于离线测试）。
 *
 * 原则与登录审计（login-audit.js）一致：对外只给固定中文句子与可枚举的分类码，
 * 上游/运行时的原始 message（可能带 URL、主机名、响应体片段）绝不外露。
 * 唯一例外是本模块 refreshFailure() 自己构造的文案——它只含本仓库写死的中文与数字计数。
 */
import { AuthLostError, CaptchaRequiredError, LoginError } from './oa.js'

/** 私有标记：只有 refreshFailure() 造的错误能凭它原样透出文案。 */
const SELF = Symbol('refresh.self')

/** 构造一个可安全外露的采集失败。文案由调用方（本仓库代码）决定，不含上游内容。 */
export function refreshFailure(message, code = 'REFRESH_FAILED') {
  return Object.assign(new Error(message), { [SELF]: true, code })
}

/** 稳定分类码，仅用于服务端日志与内部状态；不含任何上游原文。 */
export function refreshErrorClass(err) {
  if (err?.code === 'CAPTCHA_REQUIRED' || err instanceof CaptchaRequiredError) return 'captcha_required'
  if (err instanceof AuthLostError) return 'auth_lost'
  if (err?.code === 'LOGIN_FAILED' || err instanceof LoginError) return 'login_failed'
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return 'timeout'
  if (err instanceof TypeError && /fetch failed/i.test(err.message)) return 'network'
  if (err?.[SELF]) return err.code
  return 'unexpected'
}

/** 对外（含 refresh.js CLI）可展示的失败文案。只有白名单来源原样透出。 */
export function refreshErrorText(err) {
  if (err?.[SELF]) return err.message
  switch (refreshErrorClass(err)) {
    case 'captcha_required': return 'OA 统一认证要求验证码，后台自动采集已暂停；请手动登录一次统一认证后再等待下一轮采集'
    case 'auth_lost': return '采集账号登录态失效，重新认证未成功；已暂停重复登录以避免风控'
    case 'login_failed': return '采集账号登录失败，请检查 MYUSERNAME / PASSWORD 或稍后重试'
    case 'timeout': return '访问 OA 超时，本轮采集已放弃，保留上次快照'
    case 'network': return '无法连接 OA，本轮采集已放弃，保留上次快照'
    default: return '采集过程中出现未预期错误，本轮采集已放弃，保留上次快照；详情见服务端日志'
  }
}

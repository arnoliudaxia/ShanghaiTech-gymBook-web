/**
 * 会话寿命配置。只影响内存中的会话存活时间与 cookie 寿命，
 * 不涉及任何凭据落盘：密码与 OA cookie 始终只存在于进程内存。
 */
export const SESSION_DEFAULTS = {
  // 空闲 8 小时：读页面、切标签都不算操作，太短会反复要求登录。
  idleMs: 8 * 60 * 60_000,
  // 绝对寿命 30 天：从登录那一刻起算，到点必须重新认证。
  absoluteMs: 30 * 24 * 60 * 60_000,
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
// 上限用来挡住误配置（例如把分钟数填成小时数），避免会话实际永不过期。
const MAX_IDLE = 30 * 24 * HOUR
const MAX_ABSOLUTE = 365 * 24 * HOUR

function positive(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null
  if (typeof value !== 'string' || !value.trim()) return null
  const parsed = Number(value.trim())
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

/**
 * 从环境变量解析会话寿命。非法值一律回落默认值并报告，
 * 缺省时也使用放宽后的默认值，而不是库里的 30 分钟。
 */
export function sessionTtlFromEnv(env = {}) {
  const warnings = []
  const read = (name, unit, fallback, max) => {
    const raw = env[name]
    const parsed = positive(raw)
    if (parsed === null) {
      if (raw !== undefined && String(raw).trim() !== '') warnings.push(`${name}=${raw} 无效，已使用默认值`)
      return fallback
    }
    const ms = Math.round(parsed * unit)
    if (ms > max) {
      warnings.push(`${name}=${raw} 超出上限，已收敛到 ${Math.round(max / HOUR)} 小时`)
      return max
    }
    return ms
  }
  let idleMs = read('GYMBOOK_SESSION_IDLE_MINUTES', MINUTE, SESSION_DEFAULTS.idleMs, MAX_IDLE)
  let absoluteMs = read('GYMBOOK_SESSION_MAX_HOURS', HOUR, SESSION_DEFAULTS.absoluteMs, MAX_ABSOLUTE)
  // 绝对寿命必须覆盖空闲寿命，否则刚登录的会话可能立刻过期。
  if (idleMs > absoluteMs) {
    warnings.push('GYMBOOK_SESSION_IDLE_MINUTES 大于 GYMBOOK_SESSION_MAX_HOURS，已按绝对寿命收敛')
    idleMs = absoluteMs
  }
  // cookie 与绝对寿命对齐：服务端的空闲/绝对检查仍然生效，cookie 不会比会话活得更久。
  return { idleMs, absoluteMs, cookieMaxAgeMs: absoluteMs, warnings }
}

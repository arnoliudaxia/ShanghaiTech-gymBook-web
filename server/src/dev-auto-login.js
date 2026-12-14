/**
 * 开发期自动登录：把 .env 里的 MYUSERNAME / PASSWORD 直接用于个人会话，
 * 省去每次改代码后手动登录。
 *
 * 安全约束：
 * - 仅在非生产环境启用。生产下该端点一律 404，配置也不会被读取。
 * - 账号密码只从进程环境读取，永不回显到响应或日志。
 * - 仍然走与手动登录完全相同的会话创建与 CSRF/Origin 校验路径。
 */
export function createDevAutoLogin({ env = {}, production = false, enabled = false } = {}) {
  // 默认关闭，必须由调用方显式 opt-in；生产环境无论配置如何都强制关闭。
  const active = !production && enabled === true
  const username = typeof env.MYUSERNAME === 'string' ? env.MYUSERNAME.trim() : ''
  const password = typeof env.PASSWORD === 'string' ? env.PASSWORD : ''
  const configured = Boolean(username && password)
  return {
    enabled: active,
    configured,
    available: active && configured,
    /** 返回凭据副本供登录使用；未启用时返回 null，绝不抛错也不进日志。 */
    credentials() {
      if (!active || !configured) return null
      return { username, password }
    },
  }
}

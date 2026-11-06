// 配色方案：只切换 CSS 变量（见 styles.css 里的 [data-theme] 覆盖），
// 不改动页面结构、SVG 形状与任何数据/接口逻辑。
export const STORAGE_KEY = 'gymbook-theme'
export const DEFAULT_THEME = 'sage'

export const themes = [
  { id: 'sage', name: '鼠尾草', dot: '#c68a68' },
  { id: 'mist', name: '雾蓝', dot: '#8daebf' },
  { id: 'sand', name: '暖沙', dot: '#d6a26f' },
  { id: 'lilac', name: '灰紫', dot: '#b294bb' },
]

export const themeIds = themes.map(theme => theme.id)

/** 未知 / 已失效 / 非字符串的旧值一律回落到默认配色。 */
export function resolveTheme(value) {
  return themeIds.includes(value) ? value : DEFAULT_THEME
}

/** localStorage 在隐私模式或被策略禁用时可能直接抛错，取用要兜底。 */
export function safeStorage() {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

export function readTheme(storage = safeStorage()) {
  try {
    return resolveTheme(storage?.getItem?.(STORAGE_KEY))
  } catch {
    return DEFAULT_THEME
  }
}

export function saveTheme(id, storage = safeStorage()) {
  try {
    storage?.setItem?.(STORAGE_KEY, resolveTheme(id))
  } catch {
    // 写不进去就当没有记忆，不影响本次渲染
  }
}

/** 把配色写到 <html data-theme>，返回实际生效的方案 id。 */
export function applyTheme(id, root = globalThis.document?.documentElement) {
  const theme = resolveTheme(id)
  if (root?.dataset) root.dataset.theme = theme
  return theme
}
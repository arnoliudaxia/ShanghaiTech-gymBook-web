import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { sports } from './sports.js'
import {
  DEFAULT_THEME, STORAGE_KEY, applyTheme, readTheme, resolveTheme, safeStorage, saveTheme, themeIds, themes,
} from './theme.js'

const source = path => readFileSync(new URL(path, import.meta.url), 'utf8')

function fakeStorage(initial) {
  const map = new Map(initial ? [[STORAGE_KEY, initial]] : [])
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, value),
    raw: map,
  }
}

test('default theme is sage and every advertised id is selectable', () => {
  assert.equal(DEFAULT_THEME, 'sage')
  assert.deepEqual(themeIds, ['sage', 'mist', 'sand', 'lilac'])
  assert.equal(new Set(themeIds).size, themeIds.length)
  for (const theme of themes) {
    assert.ok(theme.name.length >= 2, 'each theme keeps a Chinese label for the picker')
    assert.match(theme.dot, /^#[0-9a-f]{6}$/)
  }
  for (const id of themeIds) assert.equal(resolveTheme(id), id)
})

test('unknown, stale or malformed stored values fall back to the default theme', () => {
  for (const value of [undefined, null, '', 'sepia', 'SAGE', 'sage ', 0, 1, true, {}, [], 'toString', '__proto__']) {
    assert.equal(resolveTheme(value), DEFAULT_THEME)
  }
})

test('reading and saving tolerates missing or throwing localStorage', () => {
  const storage = fakeStorage()
  assert.equal(readTheme(storage), DEFAULT_THEME)
  saveTheme('lilac', storage)
  assert.equal(storage.raw.get(STORAGE_KEY), 'lilac')
  assert.equal(readTheme(storage), 'lilac')

  // 旧版本留下的无效值不能影响渲染，读取时就回落
  assert.equal(readTheme(fakeStorage('undefined')), DEFAULT_THEME)
  assert.equal(readTheme(fakeStorage('mist')), 'mist')

  const broken = {
    getItem() { throw new Error('SecurityError') },
    setItem() { throw new Error('QuotaExceededError') },
  }
  assert.equal(readTheme(broken), DEFAULT_THEME)
  assert.doesNotThrow(() => saveTheme('sand', broken))
  assert.equal(readTheme(null), DEFAULT_THEME)
  assert.doesNotThrow(() => saveTheme('sand', null))
  assert.equal(readTheme(undefined), DEFAULT_THEME)
  assert.ok(safeStorage() === null || typeof safeStorage() === 'object', 'safeStorage never throws')
})

test('saving only ever writes a known theme id', () => {
  const storage = fakeStorage()
  saveTheme('not-a-theme', storage)
  assert.equal(storage.raw.get(STORAGE_KEY), DEFAULT_THEME)
  saveTheme('mist', storage)
  assert.equal(storage.raw.get(STORAGE_KEY), 'mist')
})

test('applying a theme writes data-theme on the root and sanitizes bad input', () => {
  const root = { dataset: {} }
  assert.equal(applyTheme('sand', root), 'sand')
  assert.equal(root.dataset.theme, 'sand')
  assert.equal(applyTheme('bogus', root), DEFAULT_THEME)
  assert.equal(root.dataset.theme, DEFAULT_THEME)
  assert.equal(applyTheme('bogus', null), DEFAULT_THEME, 'no root is not fatal')
})

test('every theme overrides exactly the same CSS tokens as the default palette', () => {
  const css = source('./styles.css')
  const block = selector => css.slice(css.indexOf(selector), css.indexOf('\n}', css.indexOf(selector)))
  assert.ok(css.includes(':root {'), 'default palette still lives on :root')
  const tokens = text => new Set([...text.matchAll(/(--[a-z0-9-]+):/g)].map(m => m[1]))
  const base = tokens(block(':root {'))
  // 字体栈与字号阶梯不是配色，主题块不需要重复它们。
  const palette = new Set([...base].filter(token => !/^--(?:font|fs)-/.test(token)))
  assert.ok(palette.size > 10, 'the palette should cover the semantic colour tokens')
  // 每个调色板变量都必须真的被 var() 使用过：改版常常留下死变量，
  // 它们会在 4 套主题里各重复一遍，白白占用篇幅且误导后来者。
  // 组件自己的 <style> 也允许消费调色板变量，所以一起扫描。
  const consumers = [css, source('./App.vue'),
    ...readdirSync(new URL('./components/', import.meta.url))
      .filter(name => name.endsWith('.vue'))
      .map(name => source(`./components/${name}`))].join('\n')
  const used = new Set([...consumers.matchAll(/var\(\s*(--[a-z0-9-]+)/g)].map(match => match[1]))
  assert.deepEqual([...palette].filter(token => !used.has(token)).sort(), [], 'palette tokens must be referenced by var()')
  for (const id of themeIds.filter(id => id !== DEFAULT_THEME)) {
    const selector = `:root[data-theme="${id}"] {`
    assert.ok(css.includes(selector), `missing palette block for ${id}`)
    const actual = tokens(block(selector))
    assert.deepEqual([...actual].sort(), [...palette].sort(), `${id} must cover every token`)
  }
})

test('sports use local monochrome icons that inherit the button color', () => {
  const explorer = source('./components/SportExplorer.vue')
  for (const { id } of sports) {
    const svg = source(`./assets/sports/${id}.svg`)
    assert.ok(explorer.includes(`../assets/sports/${id}.svg?raw`))
    assert.match(svg, /viewBox="0 0 32 32" fill="currentColor"/)
    assert.doesNotMatch(svg, /<(?:script|image|foreignObject)\b|\b(?:href|src)=|https?:\/\//i)
    assert.doesNotMatch(svg, /(?:stroke|fill)="(?!none"|currentColor")/)
  }
})

test('the picker stays compact, keyboard reachable and announces the active palette', () => {
  const picker = source('./components/ThemePicker.vue')
  assert.match(picker, /role="group"/)
  assert.match(picker, /aria-labelledby="theme-label"/)
  assert.match(picker, /:aria-pressed="picked\(theme\.id\)"/)
  assert.match(picker, /@click="select\(theme\.id\)"/)
  assert.match(picker, /<button[^>]*type="button"/, 'swatches are real buttons, so Enter/Space work')
  const app = source('./App.vue')
  assert.match(app, /import ThemePicker from '\.\/components\/ThemePicker\.vue'/)
  assert.match(app, /<ThemePicker \/>/)
  assert.match(source('./main.js'), /applyTheme\(readTheme\(\)\)/)
})
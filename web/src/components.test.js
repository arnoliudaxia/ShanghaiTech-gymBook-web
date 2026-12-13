import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse, compileScript } from '@vue/compiler-sfc'
import { createSSRApp } from 'vue'
import { renderToString } from '@vue/server-renderer'

const source = path => readFileSync(new URL(path, import.meta.url), 'utf8')

test('single-court venue counts remain blank; volleyball keeps its actual two-court count', async () => {
  const { descriptor } = parse(source('./components/VenueSelector.vue'))
  const script = compileScript(descriptor, { id: 'selector-test', inlineTemplate: true })
  const code = script.content.replaceAll('from "vue"', `from ${JSON.stringify(import.meta.resolve('vue'))}`)
  const { default: component } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
  for (const children of [1, '1', 2]) {
    const html = await renderToString(createSSRApp(component, {
      group: { name: '测试', venues: [{ id: 'venue', name: '场馆', isParent: true, children }] }, selected: 'venue', total: 1,
    }))
    assert.ok(children == 1 ? /<small>\s*<\/small>/.test(html) : html.includes('<small>2 片场地</small>'))
    assert.ok(!html.includes('1 片场地'))
  }
})

test('missing remains a numeric count, not a venue-name array', () => {
  const app = source('./App.vue')
  // Exercise the existing computed getter directly, including malformed API values.
  const getter = app.match(/const missing = computed\(\(\) => \{([\s\S]*?)\n\}\)/)?.[1]
  assert.ok(getter)
  const evaluate = new Function('data', getter)
  for (const [missing, expected] of [[0, 0], [7, 7], ['3', 3], [null, 0], [-1, 0], ['invalid', 0], [Infinity, 0]]) {
    assert.equal(evaluate({ value: { missing } }), expected)
  }
  assert.match(app, /v-if="missing">本次有 \{\{ missing \}\} 个时段未获取/)
})

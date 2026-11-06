<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { applyTheme, readTheme, resolveTheme, saveTheme, themes } from '../theme'
const current = ref(readTheme())
const picked = id => current.value === id
function select(id) {
  const theme = resolveTheme(id)
  current.value = theme
  applyTheme(theme)
  saveTheme(theme)
}
let readyFrame
onMounted(() => {
  applyTheme(current.value)
  // 首屏不播放颜色过渡，避免加载时先闪一下默认色
  readyFrame = requestAnimationFrame(() => document.documentElement.classList.add('theme-ready'))
})
onBeforeUnmount(() => cancelAnimationFrame(readyFrame))
</script>
<template>
  <div class="theme-bar">
    <span id="theme-label" class="theme-bar-label">配色</span>
    <div class="theme-options" role="group" aria-labelledby="theme-label">
      <button v-for="theme in themes" :key="theme.id" type="button" class="theme-swatch"
        :class="{ 'is-active': picked(theme.id) }" :style="{ '--dot': theme.dot }"
        :aria-pressed="picked(theme.id)" :title="`${theme.name}配色`" @click="select(theme.id)">
        <span class="theme-dot" aria-hidden="true"></span><span class="theme-name">{{ theme.name }}</span>
      </button>
    </div>
  </div>
</template>
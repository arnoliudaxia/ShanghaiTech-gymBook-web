<script setup>
import badminton from '../assets/sports/badminton.svg?raw'
import tableTennis from '../assets/sports/table-tennis.svg?raw'
import tennis from '../assets/sports/tennis.svg?raw'
import volleyball from '../assets/sports/volleyball.svg?raw'
import swimming from '../assets/sports/swimming.svg?raw'
import pickleball from '../assets/sports/pickleball.svg?raw'
const props = defineProps({ groups: Array, selected: String })
const emit = defineEmits(['select'])
// Trusted local artwork only; never insert API content as HTML.
const art = { badminton, 'table-tennis': tableTennis, tennis, volleyball, swimming, pickleball }
function navigate(event, index) {
  const count = props.groups.length
  const next = { ArrowRight: (index + 1) % count, ArrowDown: (index + 1) % count,
    ArrowLeft: (index + count - 1) % count, ArrowUp: (index + count - 1) % count,
    Home: 0, End: count - 1 }[event.key]
  if (next === undefined) return
  event.preventDefault()
  event.currentTarget.parentElement.children[next].focus()
  emit('select', props.groups[next].id)
}
</script>
<template>
  <section class="sport-explorer" aria-labelledby="sport-title">
    <header class="explorer-heading">
      <div><span class="editorial-label">运动索引 / 01</span><h2 id="sport-title">选择你的运动</h2></div>
    </header>
    <div class="sport-mosaic" role="group" aria-label="选择运动项目">
      <button v-for="(group, index) in groups" :key="group.id" type="button"
        class="sport-tile" :class="[`sport-tile--${group.id}`, { 'is-active': selected === group.id }]"
        :aria-label="`${group.name}，${group.venues.length} 个场馆`" :aria-pressed="selected === group.id"
        @click="emit('select', group.id)" @keydown="navigate($event, index)">
        <div class="sport-illustration" aria-hidden="true" v-html="art[group.id]"></div>
      </button>
    </div>
  </section>
</template>

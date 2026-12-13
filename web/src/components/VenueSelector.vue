<script setup>
defineProps({ group: Object, selected: String, total: Number })
const emit = defineEmits(['select'])
</script>
<template>
  <details class="venue-selector">
    <summary><svg width="20" height="22" viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd" d="M12 24C8 19 3 14 3 9a9 9 0 1 1 18 0q0 5-9 15M8 9a4 4 0 1 0 8 0 4 4 0 1 0-8 0"/></svg>{{ group.venues.find(v => v.id === selected)?.name }}⌄</summary>
    <div class="venue-options" role="group" aria-label="具体场馆">
      <button v-for="venue in group.venues" :key="venue.id" type="button"
        :aria-pressed="venue.id === selected" @click="emit('select', venue.id); $event.currentTarget.closest('details').open = false">
        {{ venue.name }}<small>{{ venue.uncollected ? '整体场地 · 本次未采集' : venue.isParent ? (Number(venue.children) === 1 ? '\u00a0' : `${venue.children ?? '—'} 片场地`) : '整体场地' }}</small>
      </button>
    </div>
  </details>
</template>

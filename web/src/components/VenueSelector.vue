<script setup>
defineProps({ group: Object, selected: String, total: Number })
const emit = defineEmits(['select'])
function pick(event, id) {
  emit('select', id)
  event.currentTarget.closest('details').open = false
}
</script>
<template>
  <details class="venue-selector">
    <summary>{{ group.venues.find(v => v.id === selected)?.name }}⌄</summary>
    <div class="venue-options" role="group" aria-label="具体场馆">
      <button v-for="venue in group.venues" :key="venue.id" type="button"
        :aria-pressed="venue.id === selected" @click="pick($event, venue.id)">
        {{ venue.name }}<small>{{ venue.uncollected ? '整体场地 · 本次未采集' : venue.isParent ? (Number(venue.children) === 1 ? '\u00a0' : `${venue.children ?? '—'} 片场地`) : '整体场地' }}</small>
      </button>
    </div>
  </details>
</template>

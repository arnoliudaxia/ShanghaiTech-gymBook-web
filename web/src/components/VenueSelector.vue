<script setup>
defineProps({ group: Object, selected: String, total: Number })
const emit = defineEmits(['select'])
</script>
<template>
  <section class="venue-selector" aria-labelledby="venue-title">
    <div class="venue-heading"><h2 id="venue-title">{{ group.name }} · 选择具体场馆</h2></div>
    <div class="venue-options" role="group" aria-label="具体场馆">
      <button v-for="venue in group.venues" :key="venue.id" type="button"
        :aria-pressed="venue.id === selected" @click="emit('select', venue.id)">
        {{ venue.name }}<small>{{ venue.uncollected ? '整体场地 · 本次未采集' : venue.isParent ? (Number(venue.children) === 1 ? '\u00a0' : `${venue.children ?? '—'} 片场地`) : '整体场地' }}</small>
      </button>
    </div>
  </section>
</template>

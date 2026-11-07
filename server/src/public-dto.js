const text = value => typeof value === 'string' ? value : undefined
const number = value => Number.isFinite(value) ? value : 0
const timestamp = value => Number.isFinite(value) ? value : typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : 0
const scalar = value => typeof value === 'number' ? value : text(value)
export function scheduleDto(rules) {
  return Array.isArray(rules) ? rules.map(rule => ({ expression: text(rule.expression), nextRunAt: rule.nextRunAt ?? null, running: rule.running === true })) : []
}
export function availabilityDto(snap = {}, schedule = []) {
  const data = snap.data
  return {
    status: ['idle', 'loading', 'ready', 'error'].includes(snap.status) ? snap.status : 'idle',
    error: snap.status === 'error' ? '空闲数据暂时更新失败，请稍后查看' : null,
    trigger: ['cron', 'boot', 'manual'].includes(snap.trigger) ? snap.trigger : null,
    progress: { done: number(snap.progress?.done), total: number(snap.progress?.total) },
    startedAt: timestamp(snap.startedAt), finishedAt: timestamp(snap.finishedAt), schedule: scheduleDto(schedule),
    data: data ? {
      generatedAt: text(data.generatedAt), timezone: text(data.timezone),
      dates: (data.dates || []).filter(x => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x)),
      slots: (data.slots || []).filter(x => typeof x === 'string'), missing: number(data.missing),
      skipped: (data.skipped || []).filter(x => typeof x === 'string'),
      venues: (data.venues || []).map(v => ({
        id: scalar(v.id), name: text(v.name), cat: scalar(v.cat),
        isParent: v.isParent === true, children: scalar(v.children), uncollected: v.uncollected === true,
        courtIds: Object.fromEntries(Object.entries(v.courtIds || {}).filter(([, id]) => typeof id === 'string' || typeof id === 'number')),
        availability: Object.fromEntries((data.dates || []).map(date => [date, Object.fromEntries((data.slots || []).map(slot => [slot, Array.isArray(v.availability?.[date]?.[slot]) ? v.availability[date][slot].filter(x => typeof x === 'string') : null]))])),
      })),
    } : null,
  }
}

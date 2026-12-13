import { isPast } from './time.js'
export function slotState(venue, date, slot, now) {
  if (isPast(date, slot, now)) return { kind: 'past', label: '已过' }
  const courts = venue.availability?.[date]?.[slot]
  if (!Array.isArray(courts)) return { kind: 'error', label: '未获取' }
  if (!courts.length) return { kind: 'full', label: '约满' }
  return { kind: 'free', label: `${courts.length} 片可约`, courts }
}

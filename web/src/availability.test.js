import { test } from 'node:test'
import assert from 'node:assert/strict'
import { allVenues, groupVenues, isVisibleVenueName, sports } from './sports.js'
import { slotState } from './availability.js'
import { freeSlotCount } from './time.js'

test('remaining real venues stay reachable exactly once, including skipped and new names', () => {
  const names = ['室内羽毛球场', '室内乒乓球场', '网球场', '拳击房', '舞蹈房', '跆拳道房', '健美操房', '匹克球场', '排球场']
  const skipped = ['整体田径场地', '整体田径场场地', '室外足球场', '室外篮球场', '室内篮球场', '游泳馆']
  const venues = allVenues({ venues: names.map((name, id) => ({ name, id })), skipped })
  assert.equal(venues.length, 10)
  const grouped = groupVenues(venues).flatMap(g => g.venues)
  assert.equal(new Set(grouped.map(v => v.id)).size, 10)
  assert.deepEqual(grouped.map(v => v.name).sort(), [...names, '游泳馆'].sort())
  assert.equal(groupVenues([{ name: '新增场馆', id: 'new' }])[0].id, 'other')
  assert.equal(allVenues({ venues, skipped }).length, 10)
  assert.deepEqual(venues.filter(v => v.uncollected).map(v => v.name), ['游泳馆'])
  assert.ok(venues.filter(v => v.uncollected).every(v => Object.keys(v.availability).length === 0))
})

test('basketball, athletics and outdoor football are hidden in selectors, fallback and footer notes', () => {
  const hidden = ['室外篮球场', '室内篮球场', '整体田径场地', '整体田径场场地', '室外足球场']
  const names = [...hidden, '游泳馆', '新增场馆', '排球场']
  const data = { venues: names.map((name, id) => ({ name, id })), skipped: [...hidden, '游泳馆'], missing: [...hidden, '排球场'] }
  const original = structuredClone(data)
  assert.ok(!sports.some(sport => sport.id === 'basketball'))
  assert.deepEqual(allVenues(data).map(v => v.name), ['游泳馆', '新增场馆', '排球场'])
  const groups = groupVenues(data.venues)
  assert.deepEqual(groups.map(g => g.id), ['volleyball', 'swimming', 'other'])
  assert.deepEqual(groups.find(g => g.id === 'volleyball').venues.map(v => v.name), ['排球场'])
  assert.deepEqual(groups.find(g => g.id === 'other').venues.map(v => v.name), ['新增场馆'])
  assert.deepEqual(names.filter(isVisibleVenueName), ['游泳馆', '新增场馆', '排球场'])
  // App.vue uses the same predicate for both bottom notes.
  assert.deepEqual(data.skipped.filter(isVisibleVenueName), ['游泳馆'])
  assert.deepEqual(data.missing.filter(isVisibleVenueName), ['排球场'])
  assert.deepEqual(groupVenues(data.venues.slice(0, hidden.length)), [])
  assert.deepEqual(allVenues({ skipped: hidden }), [])
  assert.deepEqual(groupVenues(allVenues({ venues: [{ name: '室内羽毛球场', id: 'badminton' }], skipped: hidden })).map(g => g.id), ['badminton'])
  assert.deepEqual(allVenues(null), [])
  assert.deepEqual(data, original, 'frontend filtering must not mutate the snapshot')
})

test('volleyball owns all volleyball names before the fallback without changing other groups', () => {
  const names = ['室内羽毛球场', '室内乒乓球场', '网球场', '匹克球场', '排球场', '室内排球场', '沙滩排球场', '游泳馆', '拳击房', '舞蹈房', '跆拳道房', '健美操房', '新增场馆']
  const venues = names.map((name, id) => ({ name, id: String(id), availability: {} }))
  const groups = groupVenues(venues)
  assert.deepEqual(groups.map(g => g.id), ['badminton', 'table-tennis', 'tennis', 'volleyball', 'swimming', 'other'])
  assert.deepEqual(groups.map(g => g.venues.map(v => v.name)), [
    names.slice(0, 1), names.slice(1, 2), names.slice(2, 4), names.slice(4, 7), names.slice(7, 8), names.slice(8),
  ])
  for (const venue of venues) {
    assert.equal(groups.flatMap(g => g.venues).filter(v => v === venue).length, 1)
  }
  assert.equal(groupVenues(allVenues({ skipped: ['排球场'] }))[0].id, 'volleyball')
})

test('accurate counts, full, missing, error and past states; refreshed courts are not cached', () => {
  const date = '2026-11-06', slot = '11:00-12:00'
  const now = { date, hm: '10:00' }
  const venue = { availability: { [date]: { [slot]: ['真实场地甲', '真实场地乙'], '12:00-13:00': [], '13:00-14:00': null } } }
  assert.equal(slotState(venue, date, slot, now).label, '2 片可约')
  assert.equal(freeSlotCount(venue, date, now), 1)
  assert.equal(slotState(venue, date, '12:00-13:00', now).kind, 'full')
  assert.equal(slotState(venue, date, '13:00-14:00', now).kind, 'error')
  assert.equal(slotState(venue, date, '14:00-15:00', now).kind, 'error')
  assert.equal(slotState(venue, date, slot, { date, hm: '11:00' }).kind, 'past')
  venue.availability[date][slot] = ['刷新后的场地']
  assert.deepEqual(slotState(venue, date, slot, now).courts, ['刷新后的场地'])
  venue.availability[date][slot] = []
  assert.equal(slotState(venue, date, slot, now).kind, 'full')
})

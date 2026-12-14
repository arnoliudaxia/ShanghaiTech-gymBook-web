import { test } from 'node:test'
import assert from 'node:assert/strict'
import { allVenues, groupVenues, isSupportedVenueName, isVisibleVenueName, sports } from './sports.js'
import { slotState } from './availability.js'
import { freeSlotCount } from './time.js'

test('only supported sports enter navigation; unsupported and unknown names have no fallback', () => {
  const names = ['室内羽毛球场', '室内乒乓球场', '网球场', '拳击房', '舞蹈房', '跆拳道房', '健美操房', '匹克球场', '排球场']
  const skipped = ['整体田径场地', '整体田径场场地', '室外足球场', '室外篮球场', '室内篮球场', '游泳馆']
  const venues = allVenues({ venues: names.map((name, id) => ({ name, id })), skipped })
  assert.equal(venues.length, 10)
  const grouped = groupVenues(venues).flatMap(g => g.venues)
  assert.equal(new Set(grouped.map(v => v.id)).size, 6)
  assert.deepEqual(grouped.map(v => v.name).sort(), ['室内羽毛球场', '室内乒乓球场', '网球场', '匹克球场', '排球场', '游泳馆'].sort())
  assert.deepEqual(groupVenues([{ name: '新增场馆', id: 'new' }]), [])
  assert.deepEqual(groupVenues(allVenues({ skipped: ['拳击房', '舞蹈房', '跆拳道房', '健美操房', '新增场馆'] })), [])
  assert.equal(allVenues({ venues, skipped }).length, 10)
  assert.deepEqual(venues.filter(v => v.uncollected).map(v => v.name), ['游泳馆'])
  assert.ok(venues.filter(v => v.uncollected).every(v => Object.keys(v.availability).length === 0))
})

test('uncollected notes list only allowlisted sport venues, never unsupported rooms', () => {
  const skipped = ['拳击房', '舞蹈房', '跆拳道房', '健美操房', '游泳馆', '匹克球场', '室外篮球场', '整体田径场场地']
  const notes = skipped.filter(isSupportedVenueName)
  assert.deepEqual(notes, ['游泳馆', '匹克球场'])
  // Unsupported rooms stay out even when they are the only skipped entries.
  assert.deepEqual(['拳击房', '舞蹈房', '跆拳道房', '健美操房'].filter(isSupportedVenueName), [])
})
test('basketball, athletics and outdoor football are hidden in selectors and footer notes', () => {
  const hidden = ['室外篮球场', '室内篮球场', '整体田径场地', '整体田径场场地', '室外足球场']
  const names = [...hidden, '游泳馆', '新增场馆', '排球场']
  const data = { venues: names.map((name, id) => ({ name, id })), skipped: [...hidden, '游泳馆'], missing: [...hidden, '排球场'] }
  const original = structuredClone(data)
  assert.ok(!sports.some(sport => sport.id === 'basketball'))
  assert.deepEqual(allVenues(data).map(v => v.name), ['游泳馆', '新增场馆', '排球场'])
  const groups = groupVenues(data.venues)
  assert.deepEqual(groups.map(g => g.id), ['volleyball', 'swimming'])
  assert.deepEqual(groups.find(g => g.id === 'volleyball').venues.map(v => v.name), ['排球场'])
  assert.ok(!groups.some(g => g.id === 'other'))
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

test('six explicit sport groups retain order and own only their matching venues', () => {
  const names = ['室内羽毛球场', '室内乒乓球场', '网球场', '匹克球场', '排球场', '室内排球场', '沙滩排球场', '游泳馆', '拳击房', '舞蹈房', '跆拳道房', '健美操房', '新增场馆']
  const venues = names.map((name, id) => ({ name, id: String(id), availability: {} }))
  const groups = groupVenues(venues)
  assert.deepEqual(groups.map(g => g.id), ['badminton', 'table-tennis', 'tennis', 'volleyball', 'swimming', 'pickleball'])
  assert.deepEqual(groups.map(g => g.venues.map(v => v.name)), [
    names.slice(0, 1), names.slice(1, 2), names.slice(2, 3), names.slice(4, 7), names.slice(7, 8), names.slice(3, 4),
  ])
  for (const [index, venue] of venues.entries()) {
    assert.equal(groups.flatMap(g => g.venues).filter(v => v === venue).length, index < 8 ? 1 : 0)
  }
  assert.equal(groupVenues(allVenues({ skipped: ['排球场'] }))[0].id, 'volleyball')
})

test('pickleball is independently reachable, never part of tennis, including skipped-only snapshots', () => {
  assert.deepEqual(sports.map(({ id, name }) => [id, name]), [
    ['badminton', '羽毛球'], ['table-tennis', '乒乓球'], ['tennis', '网球'],
    ['volleyball', '排球'], ['swimming', '游泳'], ['pickleball', '匹克球'],
  ])
  const pickleball = { id: 'pickleball-venue', name: '室内匹克球场', availability: {} }
  const tennis = { id: 'tennis-venue', name: '网球场', availability: {} }
  assert.deepEqual(groupVenues([pickleball]).map(g => [g.id, g.venues]), [['pickleball', [pickleball]]])
  const groups = groupVenues([pickleball, tennis])
  assert.deepEqual(groups.map(g => [g.id, g.venues]), [['tennis', [tennis]], ['pickleball', [pickleball]]])
  const skipped = groupVenues(allVenues({ skipped: ['匹克球场', '拳击房', '舞蹈房'] }))
  assert.deepEqual(skipped.map(g => g.id), ['pickleball'])
  assert.equal(skipped[0].venues[0].uncollected, true)
  assert.deepEqual(skipped[0].venues[0].availability, {})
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

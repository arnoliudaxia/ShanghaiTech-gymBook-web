// Apply before grouping and to footer notes so hidden venues cannot fall through to "other".
// Keep the legacy snapshot spelling as well as the actual athletics venue name.
const hiddenVenueNames = new Set(['整体田径场地', '整体田径场场地', '室外足球场'])
export function isVisibleVenueName(name) {
  return !/篮球/.test(name) && !hiddenVenueNames.has(name)
}
// Group by names, never by a fixed list of venue IDs. New OA categories remain reachable.
export const sports = [
  { id: 'badminton', name: '羽毛球', match: /羽毛球/ },
  { id: 'table-tennis', name: '乒乓球', match: /乒乓/ },
  { id: 'tennis', name: '网球与匹克球', match: /网球|匹克球/ },
  { id: 'volleyball', name: '排球', match: /排球/ },
  { id: 'swimming', name: '游泳', match: /游泳|泳池/ },
  { id: 'other', name: '综合运动', match: /.*/ },
]
// Keep other skipped OA categories selectable without inventing availability.
export function allVenues(data) {
  const venues = [...(data?.venues ?? [])]
  for (const name of data?.skipped ?? []) {
    if (!venues.some(venue => venue.name === name)) venues.push({
      id: `skipped:${name}`, name, isParent: false, uncollected: true, availability: {},
    })
  }
  return venues.filter(venue => isVisibleVenueName(venue.name))
}
export function groupVenues(venues) {
  return sports.map(sport => ({ ...sport, venues: venues.filter(venue =>
    isVisibleVenueName(venue.name) && sports.find(s => s.match.test(venue.name))?.id === sport.id,
  ) })).filter(group => group.venues.length)
}

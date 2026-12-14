// Shared exclusions for the visible venue pool, navigation and footer notes.
// Keep the legacy snapshot spelling as well as the actual athletics venue name.
const hiddenVenueNames = new Set(['整体田径场地', '整体田径场场地', '室外足球场'])
export function isVisibleVenueName(name) {
  return !/篮球/.test(name) && !hiddenVenueNames.has(name)
}
// Navigation is an explicit sport allowlist, matched by name rather than venue ID.
// Unknown categories stay in the snapshot but never fall into an unrelated sport.
export const sports = [
  { id: 'badminton', name: '羽毛球', match: /羽毛球/ },
  { id: 'table-tennis', name: '乒乓球', match: /乒乓/ },
  { id: 'tennis', name: '网球', match: /网球/ },
  { id: 'volleyball', name: '排球', match: /排球/ },
  { id: 'swimming', name: '游泳', match: /游泳|泳池/ },
  { id: 'pickleball', name: '匹克球', match: /匹克球/ },
]
// Preserve visible skipped venues without inventing availability; only allowlisted
// sports become selectable through groupVenues.
export function allVenues(data) {
  const venues = [...(data?.venues ?? [])]
  for (const name of data?.skipped ?? []) {
    if (!venues.some(venue => venue.name === name)) venues.push({
      id: `skipped:${name}`, name, isParent: false, uncollected: true, availability: {},
    })
  }
  return venues.filter(venue => isVisibleVenueName(venue.name))
}
export function sportFor(name) {
  return sports.find(sport => sport.match.test(name))
}
// Only allowlisted sports are navigable, so only their venues belong in user-facing notes.
export function isSupportedVenueName(name) {
  return isVisibleVenueName(name) && Boolean(sportFor(name))
}
export function groupVenues(venues) {
  return sports.map(sport => ({ ...sport, venues: venues.filter(venue =>
    isSupportedVenueName(venue.name) && sportFor(venue.name)?.id === sport.id,
  ) })).filter(group => group.venues.length)
}

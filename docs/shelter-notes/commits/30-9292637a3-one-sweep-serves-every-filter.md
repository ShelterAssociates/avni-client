# 30. gis: one sweep serves every map filter, with custom form filters and a disk cache

| | |
|---|---|
| Commit | `9292637a3` |
| Date | 2026-11-28 |
| Phase | Phase 9 - filters that scale to a large slum |

## Why this exists

The map's filter list was built by three separate passes over the same households: the survey
status, the answer filters (walking every household's enrolments and visits) and the form filters.
On a 7940-household slum that took **157 s, and 476 s on a hot phone**; 96% of it was the
answer-filter walk. A list that can be tapped but does nothing is worse than an honest wait.

## What it does

**One sweep.** `householdSweep.js` reads each household, enrolment and visit once and takes
everything any filter needs while the row is open. Rows come from indexed queries per collection
(241 ms against 1249 ms walking links for the same 27k encounters), in chunks so the screen stays
responsive. `formRecords.js` folds them into one record per house, and every filter, answer and
custom, is then a pure function over those records.

**Custom filters.** `customFilters.js` answers the filters the GIS server defines: *Filled / Not
filled* per form, required forms (*All filled / N missing*), toilet construction stage, pre/post
impact, who filled a form, and *Filled but not occupied*. `dateWindow.js` adds the *Overall /
financial year* dropdown. Member-level forms roll up to the house, and the legend reads
`4 houses · 7 members` (`legendCountText` in `colorCoding.js`).

**Disk cache.** `filterData.js` keeps the swept records per slum, keyed on household count, upload
queue size, last sync and preset version, so every later open rebuilds the whole list in memory.
`slumSummary.js` keeps only the house numbers of the 2.4 MB slum file after parsing.

**Opening the map.** `MapPickerScreen` waits for the scene transition (`onViewDidMount` +
`runAfterSceneTransition`; starting inline froze the previous screen, avni-client#2054), shows a
staged loader (`FullScreenLoader` now takes a `message`), and merges the one house that changed on
return from a form instead of re-reading all of them.

## Measured (Ganesh Nagar, 7940 households, 30476 visits, 44-form preset)

| Step | Cost |
|---|---|
| Loader on screen after the tap | ~0.2 s |
| Read and parse the slum file | ~4.8 s |
| Map interactive | ~6.7 s (the floor is Leaflet drawing 7849 polygons) |

## Also in this commit

- Four translation keys (`mapReadingSlum`, `mapColouringHouses`, `mapPreparingFilters`,
  `mapApplyingFilter`) in en, hi, mr, gu.
- `android/app/src/debug/res/xml/network_security_config.xml`: debug builds only, cleartext to
  `localhost`, `127.0.0.1` and `10.0.2.2` so an emulator can load Metro. Release stays loopback-only.

## Tests

7 new suites (`customFilters`, `dateWindow`, `filterData`, `formRecords`, `householdSweep`,
`slumSummary`) and extended `colorCoding` and `mapData`: 241 GIS tests pass. Answer precedence
(registration over enrolment over visit, newest visit wins, an unanswered registration question
shadows a later one) is pinned by seven tests because getting it wrong changes the legend counts.

## Not verified

Real-world speed and the look of the new loader and date dropdown need a device.

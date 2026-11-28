# 32. gis: answer a household or member question by tapping houses on the slum map

| | |
|---|---|
| Commit | `2521cee02` |
| Date | 2026-11-28 |
| Phase | Phase 10 - the map as an answer, and supported versions |

## Why this exists

An Avni question whose concept is of type **Subject** answers with one or more subjects. Avni shows
a tick list up to 30 options and, past that, a search page where each household is found and
picked one at a time, then the search repeats for the next. For forms like the *Material Delivery
Register* ("Households served") or *Meeting & Mobilization* ("Household numbers for which activity
attended by girls", "Members who attended") that means dozens of searches per form.

## What it does

Where the question's subject type lives on the slum map, the magnifier becomes a **map** button
(`SubjectFormElement.renderSearchIcon`). The map opens in a third mode, `select`, next to `pick`
and `browse`, with limited features: search, house numbers, slum switcher and nothing else.

| Question's subject type | Kind | A tap on a green house |
|---|---|---|
| Drawn on the map (Household) | `household` | Picks or unpicks it; several households on one house open a chooser |
| A member of a type drawn on the map (Family Member) | `member` | Opens the house's eligible members with tick boxes |

- **Eligible** comes from the form, not from the map: `answersToShow` minus `answersToExclude`
  (`allowedFilter`). A rule like the Delivery Register's, which lists only eligible households and
  passes a match-nothing placeholder when none are, is honoured exactly.
- Colours reuse the page's filter channel: *Selected* blue, *Can be selected* green, everything else
  grey. A `force` flag keeps the page in filter mode even when nothing is eligible, so an empty list
  never falls back to survey-status colours that would look tappable.
- The **tray** at the bottom lists every pick (`Name · #house` for members), each with ×, and
  **Done**. Back cancels without changing the answer.
- An eligible household with **no footprint** is reachable from a *N not on the map* list.
- The map opens on the slum of the form's own subject when it has one, else the slum most eligible
  or already-picked subjects live in (`initialSlumUuid`).

### Writing the answer back

Avni's answer actions **toggle**. Sending the full new selection would untick every house that was
already chosen, so `toggleDiff` sends only what changed. A top-level multi-select question gets one
batched dispatch (`answerUUIDs`), so a heavy rule like the Delivery Register's eligibility check runs
once, not once per house. A question inside a group has no batched form and goes one subject at a
time. Single-select sends the new subject, or the old one to clear it.

## Files

`src/gis/subjectPicker.js` (pure: target, eligibility, index, tap outcome, colouring, tray,
off-map list, diff, initial slum), `MapPickerScreen.js` (select mode),
`SubjectFormElement.js` (map button and write-back), `CHSNavigator.navigateToMapSelect`.

## Tests and verification

26 tests in `subjectPickerTest.js` cover every tap path. Verified on the emulator by the developer
against UAT, including the Delivery Register's rule-limited list.

## Not changed

With 30 options or fewer Avni's own tick list still shows; the map replaces only the search page.

# 31. gis: offer only the filters a house on this map can carry, once each

| | |
|---|---|
| Commit | `4c280ac62` |
| Date | 2026-11-28 |
| Phase | Phase 9 - filters that scale to a large slum |

## Why this exists

The *Shelter default* preset was filled by `seed_filter_preset` with every active form of three
subject types: 44 forms, all shown as filters, applied everywhere. On a Household map that put
about 60 entries in "Colour houses by". Many were useless or looked doubled:

- Forms of **Detailed Socio Economic Survey** and **Family Member** registration were listed on the
  Household map. A house on this map can never carry them, so they could only read *Not filled*.
- Optional forms **nobody in the slum ever filled** sat in the list as all-red filters.
- Two pairs shared a name: *Monitoring Form* (Household and Detailed Socio Economic Survey) and
  *Household* (the registration and a program-less enrolment both fall back to the subject type).
- `permittedForms` returned **every** form when it found no Avni access at all, so a worker whose
  groups matched none of the preset saw the whole list instead of none.

## What the fix does

| Rule | Where |
|---|---|
| Keep a form only if its subject type is the map's, or it rolls up from a member subject type of the map's households | `relevantForms` in `customFilters.js`; the member types come from the map subject type's group roles (`MapPickerScreen.mapSubjectTypes`) |
| No matching access means no form filters | `permittedForms` (fails closed) |
| An **optional** form must have been filled somewhere in the slum, in any year | `buildCustomCatalog` (`everFilled`). A **required** form always stays: nobody having filled it is exactly the work still to do |
| Clashing names are qualified: by subject type when the subject types differ, else by kind of form | `distinctLabels` — *Monitoring Form (Household)*, *Household (registration)* / *Household (enrolment)* |

Answer filters were checked too: they are de-duplicated by concept uuid (`chosenConcepts`), so the
doubles came only from the preset.

The preset in the database was **not** edited. These rules hide the noise on their own; trimming
the preset in the admin remains optional.

## Tests

`customFiltersTest.js`: relevance by subject type and member roll-up, fail-closed access, a
required form kept with no fills, an optional one dropped, an optional one kept when filled only in
an earlier year, and the label qualifiers. The old test that pinned the fail-open behaviour was
replaced.

// Shared by the custom filters and their tests, in its own module so customFilters.js and
// formRecords.js do not have to import each other.
import _ from "lodash";

export const FILLED = "Filled";
export const NOT_FILLED = "Not filled";

// The date a window compares against: the form's configured anchor question, else the visit's
// own date. Toilet work anchors on the agreement date, MHM on the cup-giving date.
export function anchorTime(entry, definition) {
    if (!entry) return null;
    const uuid = _.get(definition, "anchor_concept_uuid");
    if (uuid) return _.get(entry.dates, uuid, null);
    return entry.date;
}

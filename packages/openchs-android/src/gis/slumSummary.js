// What the app keeps of a slum file after parsing it.
//
// The Leaflet page loads the footprints from file:// itself, so the only thing the app needs from
// the 7849 features is each house number. Keeping those strings instead of the parsed geometry drops
// the heaviest object on the heap - on a 7940-household slum that is megabytes the phone does not
// have to hold twice.
import _ from "lodash";
import {hasBoundary, hasStructures, mapCenter} from "./mapCenter";
import {structureKey} from "./structureNumber";

// Everything the app reads off the file; `features` is deliberately not among them.
const KEPT = ["type", "avni_uuid", "slum_id", "slum_name", "boundary", "filters", "map_filters",
    "map_registration_subject_types", "custom_filters"];

export function houseNumbers(geojson) {
    return _(_.get(geojson, "features", []))
        .map(feature => String(_.get(feature, "properties.s", "")).trim())
        .reject(_.isEmpty)
        .uniqBy(structureKey)
        .sortBy(number => _.padStart(structureKey(number), 12, "0"))
        .value();
}

export function summariseSlum(geojson) {
    if (!_.isObject(geojson)) return null;
    const numbers = houseNumbers(geojson);
    const total = _.isFinite(geojson.total) ? geojson.total : _.size(_.get(geojson, "features"));
    return {
        ..._.pick(geojson, KEPT),
        total,
        numbers,
        keys: _.map(numbers, structureKey),
        // Computed before the features are let go: turf needs every coordinate.
        center: mapCenter(geojson),
        hasFootprints: hasStructures(geojson),
        hasSlumBoundary: hasBoundary(geojson),
    };
}

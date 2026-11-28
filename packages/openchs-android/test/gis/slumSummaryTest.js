import _ from "lodash";
import {assert} from "chai";
import {houseNumbers, summariseSlum} from "../../src/gis/slumSummary";

function feature(number, x = 0.1, y = 0.1) {
    return {type: "Feature", properties: {s: number},
        geometry: {type: "Polygon", coordinates: [[[x, y], [x, y + 0.001], [x + 0.001, y + 0.001], [x, y]]]}};
}

const payload = {
    type: "FeatureCollection",
    avni_uuid: "slum-uuid",
    slum_id: 1282,
    slum_name: "Ganesh Nagar",
    boundary: {type: "Polygon", coordinates: [[[0, 0], [0, 1], [1, 1], [0, 0]]]},
    filters: [{name: "Has own toilet"}],
    map_filters: [{concept_uuid: "c1", concept_name: "Functioning of the structure"}],
    custom_filters: {preset: {name: "Shelter default", version: 1}, forms: []},
    total: 3,
    features: [feature("0035", 0.2, 0.2), feature("7"), feature("35", 0.3, 0.3)],
};

describe("houseNumbers", () => {
    it("is one entry per house, numerically ordered, padding ignored", () => {
        assert.deepEqual(houseNumbers(payload), ["7", "0035"]);
    });

    it("drops features with no number", () => {
        assert.deepEqual(houseNumbers({features: [feature(""), feature("  "), feature("4")]}), ["4"]);
    });

    it("is empty for a file with no features", () => {
        assert.deepEqual(houseNumbers({}), []);
    });
});

describe("summariseSlum", () => {
    const summary = summariseSlum(payload);

    it("keeps what the app reads and drops the footprints", () => {
        assert.isUndefined(summary.features);
        assert.equal(summary.slum_id, 1282);
        assert.equal(summary.slum_name, "Ganesh Nagar");
        assert.deepEqual(summary.boundary, payload.boundary);
        assert.deepEqual(summary.map_filters, payload.map_filters);
        assert.deepEqual(summary.custom_filters, payload.custom_filters);
    });

    it("computes the centre before the footprints are let go", () => {
        assert.isNumber(summary.center.lat);
        assert.isNumber(summary.center.lng);
    });

    it("carries the house numbers and their keys", () => {
        assert.deepEqual(summary.numbers, ["7", "0035"]);
        assert.deepEqual(summary.keys, ["7", "35"]);
    });

    it("takes the server's total, falling back to counting features", () => {
        assert.equal(summary.total, 3);
        assert.equal(summariseSlum(_.omit(payload, "total")).total, 3);
    });

    it("records whether there were footprints and a boundary at all", () => {
        assert.isTrue(summary.hasFootprints);
        assert.isTrue(summary.hasSlumBoundary);
        const bare = summariseSlum({features: [], boundary: null});
        assert.isFalse(bare.hasFootprints);
        assert.isFalse(bare.hasSlumBoundary);
        assert.isNull(bare.center);
    });

    it("is nothing for a file that did not parse to an object", () => {
        assert.isNull(summariseSlum(null));
        assert.isNull(summariseSlum("nonsense"));
    });
});

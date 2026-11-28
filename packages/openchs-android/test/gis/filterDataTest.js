import {assert} from "chai";
import {dataKey, isFresh} from "../../src/gis/filterData";

const key = {avniUuid: "slum-1", subjectTypeName: "Household", households: 7940, queueCount: 0,
    lastLoaded: "2026-10-14T18:00:00Z", preset: {name: "Shelter default", version: 1}};

describe("dataKey", () => {
    it("changes when a household is registered", () => {
        assert.notEqual(dataKey(key), dataKey({...key, households: 7941}));
    });

    it("changes when something is saved locally", () => {
        assert.notEqual(dataKey(key), dataKey({...key, queueCount: 1}));
    });

    it("changes after a sync", () => {
        assert.notEqual(dataKey(key), dataKey({...key, lastLoaded: "2026-10-15T06:00:00Z"}));
    });

    it("changes when the GIS server sends a new preset version", () => {
        assert.notEqual(dataKey(key), dataKey({...key, preset: {name: "Shelter default", version: 2}}));
    });

    it("is stable for the same inputs, and survives a slum with no preset", () => {
        assert.equal(dataKey(key), dataKey({...key}));
        assert.isString(dataKey({...key, preset: undefined}));
    });
});

describe("isFresh", () => {
    const id = dataKey(key);

    it("accepts a file written for the same data", () => {
        assert.isTrue(isFresh({key: id, records: []}, id));
        assert.isTrue(isFresh({key: id, records: [{key: "1"}]}, id));
    });

    it("rejects a file whose data has moved on", () => {
        assert.isFalse(isFresh({key: "older", records: [{key: "1"}]}, id));
    });

    it("rejects a malformed file", () => {
        assert.isFalse(isFresh({key: id}, id));
        assert.isFalse(isFresh({key: id, records: "nonsense"}, id));
        assert.isFalse(isFresh(null, id));
    });
});

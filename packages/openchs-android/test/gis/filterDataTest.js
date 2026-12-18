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

describe("dataKey and what the records hold", () => {
    it("changes when the records must carry something new, so an old file is not reused", () => {
        assert.notEqual(dataKey(key), dataKey({...key, shape: "followup:1"}));
        assert.notEqual(dataKey({...key, shape: "followup:1"}), dataKey({...key, shape: "followup:1,followup:2"}));
    });

    it("is the key it always was when nothing new is asked for", () => {
        assert.equal(dataKey(key), dataKey({...key, shape: ""}));
    });
});

describe("shapeOf", () => {
    const {shapeOf} = require("../../src/gis/filterData");

    it("is empty when the server asks for nothing beyond the preset", () => {
        assert.equal(shapeOf({}), "");
        assert.equal(shapeOf({followUps: [], mapFilters: []}), "");
    });

    it("changes with the follow-up rules and with the questions chosen on the server", () => {
        const one = shapeOf({followUps: [{id: "followup:1"}], mapFilters: [{concept_uuid: "a"}]});
        assert.notEqual(one, shapeOf({followUps: [], mapFilters: [{concept_uuid: "a"}]}));
        assert.notEqual(one, shapeOf({followUps: [{id: "followup:1"}], mapFilters: [{concept_uuid: "a"}, {concept_uuid: "b"}]}));
        assert.equal(one, shapeOf({followUps: [{id: "followup:1"}], mapFilters: [{concept_uuid: "a"}]}));
    });

    it("changes with the questions the custom filters read", () => {
        const base = shapeOf({followUps: [{id: "followup:1"}], mapFilters: [{concept_uuid: "a"}]});
        const reading = shapeOf({followUps: [{id: "followup:1"}], mapFilters: [{concept_uuid: "a"}], ruleConcepts: ["b"]});
        assert.notEqual(reading, base);
        assert.notEqual(reading, shapeOf({followUps: [{id: "followup:1"}], mapFilters: [{concept_uuid: "a"}], ruleConcepts: ["c"]}));
        assert.notEqual(shapeOf({ruleConcepts: ["b"]}), "");
        // The same questions in another order read the same records.
        assert.equal(shapeOf({ruleConcepts: ["b", "c"]}), shapeOf({ruleConcepts: ["c", "b"]}));
    });
});

describe("signature", () => {
    const {signature} = require("../../src/gis/filterData");
    const definitions = {forms: [{id: "enc:Household:Water", label: "Water"}],
        menu: [{key: "duplicates", label: "", heading: "", show: true}, {key: "required", label: "", heading: "", show: true}],
        ruleFilters: [{id: "rule:1", label: "Stuck", rows: [{label: "Stuck", all: []}]}]};
    const changed = change => { const copy = JSON.parse(JSON.stringify(definitions)); change(copy); return signature(copy); };

    it("is the same for the same definitions", () => {
        assert.equal(signature(JSON.parse(JSON.stringify(definitions))), signature(definitions));
    });

    it("moves when the menu is reordered, renamed, regrouped or a line is hidden", () => {
        const base = signature(definitions);
        assert.notEqual(changed(copy => copy.menu.reverse()), base);
        assert.notEqual(changed(copy => { copy.menu[0].label = "Twice"; }), base);
        assert.notEqual(changed(copy => { copy.menu[0].heading = "Checks"; }), base);
        assert.notEqual(changed(copy => { copy.menu[0].show = false; }), base);
    });

    it("moves when a custom filter or a form's name changes", () => {
        const base = signature(definitions);
        assert.notEqual(changed(copy => { copy.ruleFilters[0].rows[0].label = "Stuck 30 days"; }), base);
        assert.notEqual(changed(copy => { copy.forms[0].label = "Water survey"; }), base);
    });

    it("is empty for nothing", () => {
        assert.equal(signature(null), "");
        assert.equal(signature(undefined), "");
    });
});

describe("the built list kept in memory", () => {
    const {recallCatalog, rememberCatalog} = require("../../src/gis/filterData");

    it("keeps one list per slum, so an older one is let go", () => {
        const store = {};
        rememberCatalog(store, "slum-a", "k1", {filters: [1]});
        rememberCatalog(store, "slum-a", "k2", {filters: [2]});
        rememberCatalog(store, "slum-b", "k1", {filters: [3]});
        assert.deepEqual(recallCatalog(store, "slum-a", "k2"), {filters: [2]});
        assert.isNull(recallCatalog(store, "slum-a", "k1"));
        assert.deepEqual(recallCatalog(store, "slum-b", "k1"), {filters: [3]});
        assert.hasAllKeys(store, ["slum-a", "slum-b"]);
    });

    it("has nothing for a slum it never saw", () => {
        assert.isNull(recallCatalog({}, "slum-a", "k1"));
    });
});

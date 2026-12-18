import _ from "lodash";
import {assert} from "chai";
import {
    KIND, PAIR_LABELS, applyCompletenessFilter, applyCompletionFilter, applyCustomFilter, applyFilledByFilter,
    applyPairFilter, applyStageFilter, buildCustomCatalog, isCustomFilter, missingLabel, parseDefinitions,
    permittedForms, applyAnomalyFilter, isOccupied, UNEXPECTED_LABEL, relevantForms, distinctLabels,
} from "../../src/gis/customFilters";
import {FILLED, NOT_FILLED} from "../../src/gis/customFilterLabels";
import {resolveWindow} from "../../src/gis/dateWindow";

const WATER = "enc:Household:Water";
const SANITATION = "enc:Household:Sanitation";
const DAILY = "penc:Household:Sanitation program:Daily Reporting";
const MHM = "enrol:Family Member:Menstrual hygiene";
const OHOT_PRE = "penc:Household:Sanitation program:OHOT Pre Impact Assessment";
const OHOT_POST = "penc:Household:Sanitation program:OHOT Post Impact Assessment";
const AGREEMENT = "c-agreement", CEMENT = "c-cement", COMPLETE = "c-complete", CANCEL = "c-cancel", CUP = "c-cup";

const time = text => new Date(text).getTime();

const PRESETS = [
    {id: "fy-2026", label: "FY 2026-27", from: "2026-04-01", to: "2027-03-31"},
    {id: "fy-2025", label: "FY 2025-26", from: "2025-04-01", to: "2026-03-31"},
];

const payload = {
    custom_filters: {
        preset: {name: "Ichalkaranji", version: 3},
        // Shaped like the server's real block: identity fields included, as avni.map_filters sends them.
        forms: [
            {id: WATER, label: "Water", kind: "enc", subject_type: "Household", program: "", encounter_type: "Water",
             required: true, rollup: "household", default_window: "overall",
             colors: {filled: "#1F8A4C", absent: "#C0392B"}},
            {id: SANITATION, label: "Sanitation", kind: "enc", subject_type: "Household", program: "",
             encounter_type: "Sanitation", required: true, rollup: "household", default_window: "overall",
             colors: {filled: "#1F8A4C", absent: "#C0392B"}},
            {id: DAILY, label: "Daily Reporting", kind: "penc", subject_type: "Household",
             program: "Sanitation program", encounter_type: "Daily Reporting", required: false, rollup: "household",
             anchor_concept_uuid: AGREEMENT, default_window: "current_fy",
             colors: {filled: "#1F8A4C", absent: "#C0392B"}},
            {id: MHM, label: "Menstrual hygiene", kind: "enrol", subject_type: "Family Member",
             program: "Menstrual hygiene", encounter_type: "", required: false, rollup: "member",
             anchor_concept_uuid: CUP, default_window: "current_fy",
             colors: {filled: "#1F8A4C", absent: "#C0392B"}},
            {id: OHOT_PRE, label: "OHOT pre", kind: "penc", subject_type: "Household",
             program: "Sanitation program", encounter_type: "OHOT Pre Impact Assessment", required: false,
             rollup: "household", default_window: "overall", colors: {filled: "#1F8A4C", absent: "#C0392B"}},
            {id: OHOT_POST, label: "OHOT post", kind: "penc", subject_type: "Household",
             program: "Sanitation program", encounter_type: "OHOT Post Impact Assessment", required: false,
             rollup: "household", default_window: "overall", colors: {filled: "#1F8A4C", absent: "#C0392B"}},
        ],
        stages: [
            {id: "stage:1", form_id: DAILY, label: "Cement given", concept_uuid: CEMENT, kind: "progress", order: 1, color: "#F0A30A"},
            {id: "stage:2", form_id: DAILY, label: "Toilet complete", concept_uuid: COMPLETE, kind: "progress", order: 2, color: "#1F8A4C"},
            {id: "stage:3", form_id: DAILY, label: "Agreement cancelled", concept_uuid: CANCEL, kind: "cancelled", order: 9, color: "#888888"},
        ],
        pairs: [{id: "ohot", label: "OHOT impact", pre_form_id: OHOT_PRE, post_form_id: OHOT_POST}],
        date_presets: PRESETS,
        completeness: {label: "Required forms", default_window: "overall"},
        filled_by: {enabled: true},
        occupancy: {concept_uuid: "c-occupancy", concept_name: "Type of structure occupancy_1",
                    occupied: ["Occupied house"]},
    },
};

const definitions = parseDefinitions(payload);
const formDef = id => _.find(definitions.forms, {id});

function entry({filled = true, date = "2026-05-01", filledBy = null, dates = {}} = {}) {
    return {
        filled,
        date: date ? time(date) : null,
        filledBy,
        count: 1,
        dates: _.mapValues(dates, value => time(value)),
    };
}

function record(key, forms = {}, members = [], occupancy = "Occupied house") {
    return {key, uuid: "hh-" + key, forms, members, occupancy};
}

describe("parseDefinitions", () => {
    it("reads the block the server sent", () => {
        assert.deepEqual(definitions.preset, {name: "Ichalkaranji", version: 3});
        assert.equal(definitions.forms.length, 6);
        assert.equal(definitions.stages.length, 3);
        assert.isTrue(definitions.filledBy);
        assert.deepEqual(definitions.datePresets, PRESETS);
    });

    it("is nothing at all for a payload from an older server", () => {
        assert.isNull(parseDefinitions({}));
        assert.isNull(parseDefinitions(undefined));
        assert.isNull(parseDefinitions({custom_filters: null}));
    });

    it("drops a form definition with no id", () => {
        assert.deepEqual(parseDefinitions({custom_filters: {forms: [{label: "Broken"}]}}).forms, []);
    });
});

describe("applyCompletionFilter", () => {
    const records = [
        record("1", {[WATER]: entry()}),
        record("2", {}),
        record("3", {[WATER]: entry({filled: false})}),
    ];

    it("splits the slum into filled and not filled", () => {
        const {answerByKey} = applyCompletionFilter({records, definition: formDef(WATER)});
        assert.deepEqual(answerByKey, {"1": FILLED, "2": NOT_FILLED, "3": NOT_FILLED});
    });

    it("takes the colours the server chose", () => {
        const {answerColors} = applyCompletionFilter({records, definition: formDef(WATER)});
        assert.deepEqual(answerColors, {[FILLED]: "#1F8A4C", [NOT_FILLED]: "#C0392B"});
    });

    it("reads the anchor date, not the visit date, through a window", () => {
        const definition = formDef(DAILY);
        const inside = record("1", {[DAILY]: entry({date: "2026-09-01", dates: {[AGREEMENT]: "2026-06-01"}})});
        const outside = record("2", {[DAILY]: entry({date: "2026-09-01", dates: {[AGREEMENT]: "2025-06-01"}})});
        const window = resolveWindow("fy-2026", PRESETS);
        const {answerByKey} = applyCompletionFilter({records: [inside, outside], definition, window});
        assert.deepEqual(answerByKey, {"1": FILLED, "2": NOT_FILLED});
    });

    it("counts a form with no anchor answer as not filled once a window is active", () => {
        const only = record("1", {[DAILY]: entry({date: "2026-09-01"})});
        const window = resolveWindow("fy-2026", PRESETS);
        assert.deepEqual(applyCompletionFilter({records: [only], definition: formDef(DAILY), window}).answerByKey,
            {"1": NOT_FILLED});
    });

    it("gives a house with several households the first one's answer", () => {
        const twice = [record("5", {[WATER]: entry()}), record("5", {})];
        assert.deepEqual(applyCompletionFilter({records: twice, definition: formDef(WATER)}).answerByKey, {"5": FILLED});
    });

    it("rolls a member-level form up to the household and counts the members", () => {
        const records = [
            record("1", {}, [{uuid: "m1", forms: {[MHM]: entry({dates: {[CUP]: "2026-08-01"}})}},
                            {uuid: "m2", forms: {[MHM]: entry({dates: {[CUP]: "2026-09-01"}})}}]),
            record("2", {}, [{uuid: "m3", forms: {}}]),
        ];
        const window = resolveWindow("fy-2026", PRESETS);
        const result = applyCompletionFilter({records, definition: formDef(MHM), window});
        assert.deepEqual(result.answerByKey, {"1": FILLED, "2": NOT_FILLED});
        assert.equal(result.memberCounts[FILLED], 2);
        assert.equal(result.memberCounts[NOT_FILLED], 0);
    });
});

describe("applyCompletenessFilter", () => {
    it("separates the houses with every required form from the ones missing some", () => {
        const records = [
            record("1", {[WATER]: entry(), [SANITATION]: entry()}),
            record("2", {[WATER]: entry()}),
            record("3", {}),
        ];
        const {answerByKey} = applyCompletenessFilter({records, definitions, window: null});
        assert.deepEqual(answerByKey, {"1": "All filled", "2": "1 missing", "3": "2 missing"});
    });

    it("orders the legend from all filled upwards", () => {
        const records = [
            record("1", {}),
            record("2", {[WATER]: entry(), [SANITATION]: entry()}),
            record("3", {[WATER]: entry()}),
        ];
        const {answerColors} = applyCompletenessFilter({records, definitions, window: null});
        assert.deepEqual(_.keys(answerColors), ["All filled", "1 missing", "2 missing"]);
    });

    it("says it plainly for one missing form", () => {
        assert.equal(missingLabel(0), "All filled");
        assert.equal(missingLabel(1), "1 missing");
        assert.equal(missingLabel(3), "3 missing");
    });

    it("has nothing to colour when no form is required", () => {
        const none = parseDefinitions({custom_filters: {forms: [{id: WATER, label: "Water"}]}});
        assert.deepEqual(applyCompletenessFilter({records: [record("1", {})], definitions: none}).answerByKey, {});
    });
});

describe("applyStageFilter", () => {
    const stages = definitions.stages;
    const definition = formDef(DAILY);

    it("colours a house by the furthest stage it has reached", () => {
        const records = [
            record("1", {[DAILY]: entry({dates: {[CEMENT]: "2026-05-01"}})}),
            record("2", {[DAILY]: entry({dates: {[CEMENT]: "2026-05-01", [COMPLETE]: "2026-07-01"}})}),
        ];
        assert.deepEqual(applyStageFilter({records, definition, stages}).answerByKey,
            {"1": "Cement given", "2": "Toilet complete"});
    });

    it("lets a cancelled agreement win over any progress", () => {
        const records = [record("1", {[DAILY]: entry({dates: {[COMPLETE]: "2026-07-01", [CANCEL]: "2026-08-01"}})})];
        assert.deepEqual(applyStageFilter({records, definition, stages}).answerByKey, {"1": "Agreement cancelled"});
    });

    it("leaves a house with the form but no stage date uncoloured", () => {
        const records = [record("1", {[DAILY]: entry()})];
        assert.deepEqual(applyStageFilter({records, definition, stages}).answerByKey, {});
    });

    it("only counts stage dates inside the window", () => {
        const records = [record("1", {[DAILY]: entry({dates: {[CEMENT]: "2025-05-01", [COMPLETE]: "2026-07-01"}})})];
        const window = resolveWindow("fy-2026", PRESETS);
        assert.deepEqual(applyStageFilter({records, definition, stages, window}).answerByKey, {"1": "Toilet complete"});
    });

    it("takes each stage's own colour from the server", () => {
        const records = [record("1", {[DAILY]: entry({dates: {[CEMENT]: "2026-05-01"}})})];
        assert.equal(applyStageFilter({records, definition, stages}).answerColors["Cement given"], "#F0A30A");
    });
});

describe("applyPairFilter", () => {
    const pair = definitions.pairs[0];

    it("shows which houses still owe the post form", () => {
        const records = [
            record("1", {[OHOT_PRE]: entry(), [OHOT_POST]: entry()}),
            record("2", {[OHOT_PRE]: entry()}),
            record("3", {[OHOT_POST]: entry()}),
            record("4", {}),
        ];
        const {answerByKey} = applyPairFilter({records, pair, definitions});
        assert.deepEqual(answerByKey, {"1": PAIR_LABELS.both, "2": PAIR_LABELS.preOnly, "3": PAIR_LABELS.postOnly});
    });

    it("has nothing to colour when the pair names a form the preset does not carry", () => {
        const broken = {id: "x", label: "X", pre_form_id: "missing", post_form_id: OHOT_POST};
        assert.deepEqual(applyPairFilter({records: [record("1", {})], pair: broken, definitions}).answerByKey, {});
    });
});

describe("applyFilledByFilter", () => {
    it("colours each house by the login that filled the form", () => {
        const records = [
            record("1", {[WATER]: entry({filledBy: "asha.k"})}),
            record("2", {[WATER]: entry({filledBy: "ravi.p"})}),
            record("3", {[WATER]: entry({filledBy: null})}),
            record("4", {}),
        ];
        const {answerByKey, answerColors} = applyFilledByFilter({records, definition: formDef(WATER)});
        assert.deepEqual(answerByKey, {"1": "asha.k", "2": "ravi.p"});
        assert.deepEqual(_.keys(answerColors), ["asha.k", "ravi.p"]);
    });
});

describe("buildCustomCatalog", () => {
    const records = [
        record("1", {[WATER]: entry({filledBy: "asha.k"}), [OHOT_PRE]: entry(),
                     [DAILY]: entry({dates: {[AGREEMENT]: "2026-06-01", [CEMENT]: "2026-06-05"}})}),
        record("2", {}),
    ];

    it("offers a filter per form, a stage filter, the pair, completeness and filled-by", () => {
        const keys = _.map(buildCustomCatalog({records, definitions}), "key");
        assert.include(keys, `${KIND.completion}:${WATER}`);
        assert.include(keys, `${KIND.stage}:${DAILY}`);
        assert.include(keys, `${KIND.pair}:ohot`);
        assert.include(keys, KIND.completeness);
        assert.include(keys, `${KIND.filledBy}:${WATER}`);
    });

    it("labels and counts each filter for the dropdown", () => {
        const water = _.find(buildCustomCatalog({records, definitions}), {key: `${KIND.completion}:${WATER}`});
        assert.equal(water.label, "Water");
        assert.equal(water.kind, KIND.completion);
        assert.equal(water.count, 2);
    });

    it("opens a project filter on this financial year and a survey filter on everything", () => {
        const catalog = buildCustomCatalog({records, definitions});
        assert.equal(_.find(catalog, {key: `${KIND.completion}:${DAILY}`}).defaultWindow, "fy-2026");
        assert.equal(_.find(catalog, {key: `${KIND.completion}:${WATER}`}).defaultWindow, "overall");
    });

    it("offers filled-by only for the forms that count for completeness", () => {
        const withUsers = [record("1", {
            [WATER]: entry({filledBy: "asha.k"}),
            [DAILY]: entry({filledBy: "ravi.p", dates: {[AGREEMENT]: "2026-06-01"}}),
        })];
        const keys = _.map(buildCustomCatalog({records: withUsers, definitions}), "key");
        assert.include(keys, `${KIND.filledBy}:${WATER}`, "Water is required");
        assert.notInclude(keys, `${KIND.filledBy}:${DAILY}`, "Daily Reporting is not");
    });

    it("leaves out a filter nothing on the map matches", () => {
        const keys = _.map(buildCustomCatalog({records, definitions}), "key");
        assert.notInclude(keys, `${KIND.filledBy}:${SANITATION}`);
    });

    it("keeps a required form nobody filled yet, since that is the work still to do", () => {
        const keys = _.map(buildCustomCatalog({records, definitions}), "key");
        assert.include(keys, `${KIND.completion}:${SANITATION}`);
    });

    it("drops an optional form nobody in the slum ever filled", () => {
        const keys = _.map(buildCustomCatalog({records, definitions}), "key");
        assert.notInclude(keys, `${KIND.completion}:${OHOT_POST}`);
        assert.include(keys, `${KIND.completion}:${OHOT_PRE}`);
    });

    it("judges an optional form by every year, not only the default window", () => {
        const lastYear = [record("1", {[DAILY]: entry({dates: {[AGREEMENT]: "2025-06-01"}})})];
        const keys = _.map(buildCustomCatalog({records: lastYear, definitions}), "key");
        assert.include(keys, `${KIND.completion}:${DAILY}`);
    });

    it("never lists two filters under one name", () => {
        const twins = parseDefinitions({custom_filters: {date_presets: PRESETS, forms: [
            {id: "enc:Household:Monitoring Form", label: "Monitoring Form", kind: "enc", subject_type: "Household", required: true},
            {id: "enc:DSES:Monitoring Form", label: "Monitoring Form", kind: "enc", subject_type: "DSES", required: true},
        ]}});
        const labels = _.map(buildCustomCatalog({records, definitions: twins}), "label");
        assert.deepEqual(labels, ["Monitoring Form (Household)", "Monitoring Form (DSES)"]);
    });

    it("respects a form the admin switched off as a filter", () => {
        const hidden = parseDefinitions({custom_filters: {
            forms: [{id: WATER, label: "Water", show_as_filter: false}], date_presets: PRESETS,
        }});
        assert.deepEqual(buildCustomCatalog({records, definitions: hidden}), []);
    });

    it("is empty without definitions", () => {
        assert.deepEqual(buildCustomCatalog({records, definitions: null}), []);
    });

    it("marks a member roll-up so the legend can show both counts", () => {
        const withMember = [record("1", {}, [{uuid: "m1", forms: {[MHM]: entry({dates: {[CUP]: "2026-08-01"}})}}])];
        const mhm = _.find(buildCustomCatalog({records: withMember, definitions}), {key: `${KIND.completion}:${MHM}`});
        assert.isTrue(mhm.memberRollup);
    });
});

describe("applyCustomFilter", () => {
    const records = [record("1", {[WATER]: entry()})];

    it("dispatches on the filter kind", () => {
        const filter = {key: `${KIND.completion}:${WATER}`, kind: KIND.completion, definition: formDef(WATER)};
        assert.deepEqual(applyCustomFilter(filter, {records, definitions, window: null}).answerByKey, {"1": FILLED});
    });

    it("has nothing to say about a kind it does not know", () => {
        assert.deepEqual(applyCustomFilter({kind: "concept"}, {records, definitions}), {answerByKey: {}, answerColors: {}});
    });

    it("recognises its own kinds and leaves the others alone", () => {
        assert.isTrue(isCustomFilter({kind: KIND.stage}));
        assert.isFalse(isCustomFilter({kind: "concept"}));
        assert.isFalse(isCustomFilter({kind: "duplicates"}));
        assert.isFalse(isCustomFilter(undefined));
    });
});

// What a worker may colour houses by follows Avni's own access groups: a group with no programme
// privileges sees household and encounter filters only.
describe("permittedForms", () => {
    const fullAccess = {
        Household: {
            programs: ["Sanitation program"],
            encounterTypes: ["Water", "Sanitation"],
            programEncounterTypes: ["Daily Reporting", "OHOT Pre Impact Assessment", "OHOT Post Impact Assessment"],
        },
        "Family Member": {programs: ["Menstrual hygiene"], encounterTypes: [], programEncounterTypes: []},
    };

    it("keeps every form the groups allow", () => {
        const permitted = permittedForms(definitions, fullAccess);
        assert.deepEqual(_.map(permitted.forms, "id").sort(),
            [DAILY, OHOT_POST, OHOT_PRE, SANITATION, WATER, MHM].sort());
    });

    it("drops an encounter the groups do not allow", () => {
        const noWater = {...fullAccess, Household: {...fullAccess.Household, encounterTypes: ["Sanitation"]}};
        assert.notInclude(_.map(permittedForms(definitions, noWater).forms, "id"), WATER);
    });

    it("gives an RHS-style group with no programmes only household and encounter filters", () => {
        const rhsOnly = {Household: {programs: [], encounterTypes: ["Water", "Sanitation"], programEncounterTypes: []}};
        const permitted = permittedForms(definitions, rhsOnly);
        assert.deepEqual(_.map(permitted.forms, "id").sort(), [SANITATION, WATER].sort());
        assert.deepEqual(permitted.stages, []);
        assert.deepEqual(permitted.pairs, []);
    });

    it("drops a subject type the worker may not view at all", () => {
        const householdOnly = {Household: fullAccess.Household};
        assert.notInclude(_.map(permittedForms(definitions, householdOnly).forms, "id"), MHM);
    });

    it("drops the stages and pairs of a form it dropped", () => {
        const noDaily = {...fullAccess, Household: {...fullAccess.Household, programEncounterTypes: []}};
        const permitted = permittedForms(definitions, noDaily);
        assert.deepEqual(permitted.stages, []);
        assert.deepEqual(permitted.pairs, []);
    });

    it("withdraws completeness when no required form survives", () => {
        const nothingRequired = {Household: {programs: [], encounterTypes: [], programEncounterTypes: []}};
        assert.isNull(permittedForms(definitions, nothingRequired).completeness);
        assert.isNotNull(permittedForms(definitions, fullAccess).completeness);
    });

    it("has nothing to filter without definitions", () => {
        assert.isNull(permittedForms(null, fullAccess));
    });
});


// Encounters and programmes are only expected where the structure is occupied.
describe("occupancy", () => {
    const occupancy = definitions.occupancy;

    it("counts the configured answers as occupied", () => {
        assert.isTrue(isOccupied(record("1", {}, [], "Occupied house"), occupancy));
        assert.isFalse(isOccupied(record("1", {}, [], "Shop"), occupancy));
        assert.isFalse(isOccupied(record("1", {}, [], "Locked house"), occupancy));
    });

    it("treats a structure with no answer as not occupied", () => {
        assert.isFalse(isOccupied(record("1", {}, [], null), occupancy));
    });

    it("expects every structure to be filled when no rule is configured", () => {
        assert.isTrue(isOccupied(record("1", {}, [], "Shop"), null));
        assert.isTrue(isOccupied(record("1", {}, [], null), {occupied: []}));
    });

    it("leaves a shop uncoloured instead of calling it missing", () => {
        const records = [
            record("1", {[WATER]: entry()}),
            record("2", {}, [], "Shop"),
            record("3", {}),
        ];
        const {answerByKey} = applyCompletionFilter({records, definition: formDef(WATER), occupancy});
        assert.deepEqual(answerByKey, {"1": FILLED, "3": NOT_FILLED});
    });

    it("keeps a shop out of the required-forms roll-up too", () => {
        const records = [record("1", {}, [], "Shop"), record("2", {})];
        const {answerByKey} = applyCompletenessFilter({records, definitions, window: null});
        assert.deepEqual(_.keys(answerByKey), ["2"]);
    });
});

// The other way round: data recorded against a structure that is not occupied.
describe("applyAnomalyFilter", () => {
    it("finds a non-occupied structure that carries a form anyway", () => {
        const records = [
            record("1", {[WATER]: entry()}, [], "Shop"),
            record("2", {[WATER]: entry()}, [], "Locked house"),
            record("3", {}, [], "Shop"),
            record("4", {[WATER]: entry()}),
        ];
        const {answerByKey} = applyAnomalyFilter({records, definitions});
        assert.deepEqual(answerByKey, {"1": "Shop", "2": "Locked house"});
    });

    it("labels a structure with no occupancy answer", () => {
        const records = [record("1", {[WATER]: entry()}, [], null)];
        assert.deepEqual(applyAnomalyFilter({records, definitions}).answerByKey, {"1": UNEXPECTED_LABEL});
    });

    it("counts a member-level form as data too", () => {
        const records = [record("1", {}, [{uuid: "m1", forms: {[MHM]: entry({dates: {[CUP]: "2026-08-01"}})}}], "Shop")];
        assert.deepEqual(applyAnomalyFilter({records, definitions}).answerByKey, {"1": "Shop"});
    });

    it("has nothing to say when no occupancy rule is configured", () => {
        const bare = parseDefinitions({custom_filters: {forms: [{id: WATER, label: "Water"}]}});
        assert.deepEqual(applyAnomalyFilter({records: [record("1", {[WATER]: entry()}, [], "Shop")],
            definitions: bare}).answerByKey, {});
    });

    it("is offered in the catalog when the rule is configured", () => {
        const records = [record("1", {[WATER]: entry()}, [], "Shop")];
        const keys = _.map(buildCustomCatalog({records, definitions}), "key");
        assert.include(keys, KIND.anomaly);
    });
});

describe("relevantForms", () => {
    it("keeps the map's own forms and its members' roll-up forms", () => {
        const ids = _.map(relevantForms(definitions, {subjectTypeName: "Household", memberSubjectTypeNames: ["Family Member"]}).forms, "id");
        assert.sameMembers(ids, [WATER, SANITATION, DAILY, MHM, OHOT_PRE, OHOT_POST]);
    });

    it("drops forms of a subject type the map's houses can never carry", () => {
        const ids = _.map(relevantForms(definitions, {subjectTypeName: "Household"}).forms, "id");
        assert.notInclude(ids, MHM);
        assert.include(ids, WATER);
    });

    it("drops the stages, pairs and completeness of forms it dropped", () => {
        const other = relevantForms(definitions, {subjectTypeName: "Detailed Socio Economic Survey"});
        assert.deepEqual(other.forms, []);
        assert.deepEqual(other.stages, []);
        assert.deepEqual(other.pairs, []);
        assert.isNull(other.completeness);
    });

    it("leaves the definitions alone when the map's subject type is unknown", () => {
        assert.strictEqual(relevantForms(definitions, {}), definitions);
        assert.isNull(relevantForms(null, {subjectTypeName: "Household"}));
    });
});

describe("permittedForms without any access", () => {
    it("offers nothing rather than everything", () => {
        assert.deepEqual(permittedForms(definitions, {}).forms, []);
        assert.deepEqual(permittedForms(definitions, null).forms, []);
    });
});

describe("distinctLabels", () => {
    it("names the subject type when two subject types share a form name", () => {
        const labels = _.map(distinctLabels([
            {label: "Monitoring Form", kind: "enc", subject_type: "Household"},
            {label: "Monitoring Form", kind: "enc", subject_type: "Detailed Socio Economic Survey"},
        ]), "label");
        assert.deepEqual(labels, ["Monitoring Form (Household)", "Monitoring Form (Detailed Socio Economic Survey)"]);
    });

    it("names the kind of form when one subject type has two forms of that name", () => {
        const labels = _.map(distinctLabels([
            {label: "Household", kind: "reg", subject_type: "Household"},
            {label: "Household", kind: "enrol", subject_type: "Household"},
        ]), "label");
        assert.deepEqual(labels, ["Household (registration)", "Household (enrolment)"]);
    });

    it("leaves a unique name untouched", () => {
        const forms = [{label: "Water", kind: "enc", subject_type: "Household"}];
        assert.strictEqual(distinctLabels(forms)[0], forms[0]);
    });
});

describe("follow-up rules in the definitions", () => {
    const FOLLOW_UP_FORM = "penc:Family Member:Menstrual hygiene:Menstrual hygiene Follow-up";
    const rule = {id: "followup:1", label: "Cup follow-up", form_id: FOLLOW_UP_FORM, rollup: "member",
        concept_uuid: "c-used", positive: ["Yes"], done_after: 2, stop_after: 3,
        stop_label: "Take cup back", done_label: "Done - using cup"};
    const form = {id: FOLLOW_UP_FORM, label: "Menstrual hygiene Follow-up", kind: "penc", subject_type: "Family Member",
        program: "Menstrual hygiene", encounter_type: "Menstrual hygiene Follow-up", rollup: "member",
        default_window: "current_fy", show_as_filter: false};
    const block = {custom_filters: {preset: {name: "Shelter default", version: 2}, forms: [form], follow_ups: [rule]}};
    const visits = answers => answers.map((answer, index) => ({date: time("2026-01-10") + index * 86400000,
        answers: {"c-used": answer}}));
    const records = [{key: "7", uuid: "h7", forms: {},
        members: [{uuid: "m1", forms: {[FOLLOW_UP_FORM]: {filled: true, history: visits(["No", "No", "No"])}}}]}];

    it("are read from the server's block", () => {
        assert.deepEqual(parseDefinitions(block).followUps, [rule]);
    });

    it("are empty for a server that sends none", () => {
        assert.deepEqual(parseDefinitions(payload).followUps, []);
    });

    it("are dropped for a worker whose groups may not view the follow-up form", () => {
        const definitions = parseDefinitions(block);
        const allowed = {"Family Member": {programs: ["Menstrual hygiene"], encounterTypes: [],
            programEncounterTypes: ["Menstrual hygiene Follow-up"]}};
        assert.lengthOf(permittedForms(definitions, allowed).followUps, 1);
        assert.lengthOf(permittedForms(definitions, {"Family Member": {programs: [], encounterTypes: [],
            programEncounterTypes: []}}).followUps, 0);
    });

    it("become one filter each in the list, even when the form itself is hidden", () => {
        const catalog = buildCustomCatalog({records, definitions: parseDefinitions(block)});
        assert.deepEqual(_.map(catalog, "label"), ["Cup follow-up"]);
        assert.equal(catalog[0].kind, KIND.followUp);
        assert.isFalse(catalog[0].hasDates);
        assert.equal(catalog[0].count, 1);
    });

    it("colour the map through applyCustomFilter", () => {
        const definitions = parseDefinitions(block);
        const [filter] = buildCustomCatalog({records, definitions});
        assert.deepEqual(applyCustomFilter(filter, {records, definitions}).answerByKey, {"7": "Take cup back"});
        assert.isTrue(isCustomFilter(filter));
    });
});

describe("custom rule filters and the menu in the definitions", () => {
    const ruleFilter = {id: "rule:1", label: "Water survey", rows: [
        {label: "Missing", color: "#C0392B", all: [{type: "form", form_id: WATER, op: "not_filled"}]},
        {label: "Done", color: "#1F8A4C", all: []},
    ]};
    const stageRule = {id: "rule:2", label: "Toilets done", rows: [
        {label: "Complete", color: "#1F8A4C", all: [{type: "stage", form_id: DAILY, op: "reached", stages: ["Toilet complete"]}]}]};
    const menu = [{key: "required", label: "Surveys missing", heading: "", show: true}];
    const block = {custom_filters: {...payload.custom_filters, rule_filters: [ruleFilter, stageRule], menu}};
    const withRules = parseDefinitions(block);
    const access = (encounterTypes, programEncounterTypes = []) => ({Household: {
        programs: _.isEmpty(programEncounterTypes) ? [] : ["Sanitation program"], encounterTypes, programEncounterTypes}});

    it("are read from the server's block", () => {
        assert.deepEqual(withRules.ruleFilters, [ruleFilter, stageRule]);
        assert.deepEqual(withRules.menu, menu);
    });

    it("are absent from an older server's block", () => {
        assert.deepEqual(definitions.ruleFilters, []);
        assert.isNull(definitions.menu);
    });

    it("keep a rule filter only when the worker may see every form it names", () => {
        assert.deepEqual(_.map(permittedForms(withRules, access(["Water"], ["Daily Reporting"])).ruleFilters, "id"), ["rule:1", "rule:2"]);
        assert.deepEqual(_.map(permittedForms(withRules, access(["Water"])).ruleFilters, "id"), ["rule:1"]);
        assert.deepEqual(_.map(permittedForms(withRules, access(["Sanitation"])).ruleFilters, "id"), []);
    });

    it("carry the menu through the access check untouched", () => {
        assert.deepEqual(permittedForms(withRules, access(["Water"])).menu, menu);
    });

    const records = [record("1", {[WATER]: entry()}), record("2", {})];

    it("offer a rule filter in the list with the houses it colours", () => {
        const offered = _.find(buildCustomCatalog({records, definitions: withRules}), {key: "rule:1"});
        assert.include(offered, {label: "Water survey", kind: KIND.rule, count: 2, hasDates: false});
        assert.isTrue(isCustomFilter(offered));
    });

    it("leave out a rule filter no house meets", () => {
        assert.isUndefined(_.find(buildCustomCatalog({records, definitions: withRules}), {key: "rule:2"}));
    });

    it("are applied like any other filter", () => {
        const offered = _.find(buildCustomCatalog({records, definitions: withRules}), {key: "rule:1"});
        const result = applyCustomFilter(offered, {records, definitions: withRules, window: null});
        assert.deepEqual(result.answerByKey, {1: "Done", 2: "Missing"});
        assert.deepEqual(result.answerColors, {Missing: "#C0392B", Done: "#1F8A4C"});
    });
});

describe("a custom filter that fails", () => {
    it("is left out, and every other filter is still offered", () => {
        const withRules = parseDefinitions({custom_filters: {...payload.custom_filters, rule_filters: [
            {id: "rule:1", label: "Good", rows: [{label: "Any", color: "#1F8A4C", all: []}]},
            {id: "rule:2", label: "Bad", rows: [{label: "Any", color: "#1F8A4C", all: []}]},
        ]}});
        // A filter whose rows throw when read, as a malformed payload could.
        Object.defineProperty(withRules.ruleFilters[1], "rows", {get: () => { throw new Error("broken"); }});
        const records = [record("1", {[WATER]: entry()})];
        const keys = _.map(buildCustomCatalog({records, definitions: withRules}), "key");
        assert.include(keys, "rule:1");
        assert.notInclude(keys, "rule:2");
        assert.include(keys, `${KIND.completion}:${WATER}`);
    });
});

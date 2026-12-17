import _ from "lodash";
import {assert} from "chai";
import {Concept} from "avni-models";
import {
    DUPLICATES_FILTER_KEY, STATUS, applyConceptFilter, applyDuplicateFilter, applyFilter, buildFilterCatalog,
    buildStatusMap, canViewSubjectType, chosenConcepts, codedConceptsOnForm, codedConceptsOnForms, duplicateCount,
    statusCounts, answerCounts, mergeStatus,
} from "../../src/gis/mapData";
import {ANSWER_PALETTE} from "../../src/gis/colorCoding";
import {KIND, parseDefinitions} from "../../src/gis/customFilters";
import {FILLED, NOT_FILLED} from "../../src/gis/customFilterLabels";

const YES = "yes-uuid", NO = "no-uuid";
const TOILET = {uuid: "toilet-uuid", name: "Do you have a toilet at home?", datatype: Concept.dataType.Coded,
    answers: [{concept: {uuid: YES}, answerOrder: 1}, {concept: {uuid: NO}, answerOrder: 2}]};
const OCCUPANCY = {uuid: "occ-uuid", name: "Type of structure occupancy", datatype: Concept.dataType.Coded, answers: []};
const conceptService = {getConceptByUUID: uuid => ({[YES]: {name: "Yes"}, [NO]: {name: "No"}}[uuid])};

function subject(uuid, firstName, answers = {}) {
    return {
        uuid, firstName,
        observations: _.map(answers, (value, conceptUuid) => ({
            concept: conceptUuid === TOILET.uuid ? TOILET : OCCUPANCY,
            getValueWrapper: () => ({getValue: () => value}),
        })),
    };
}

const subjects = [
    subject("a", "0001", {[TOILET.uuid]: NO}),
    subject("b", "0002", {[TOILET.uuid]: YES}),
    subject("c", "2", {[TOILET.uuid]: YES}),        // same house as "b", padded differently
    subject("d", "0003"),                             // no answers
];

// What one sweep leaves behind per household; every filter family now reads these.
function record(key, answers = {}, extra = {}) {
    return {key, uuid: "hh-" + key, occupancy: null, forms: {}, members: [], answers, ...extra};
}

const records = [
    record("1", {[TOILET.uuid]: NO}),
    record("2", {[TOILET.uuid]: YES}),
    record("2", {[TOILET.uuid]: YES}),   // second household on the same house number
    record("3"),                          // no answers
];

describe("buildStatusMap", () => {
    it("marks a house registered once as registered and twice as duplicate", () => {
        const statusMap = buildStatusMap(subjects);
        assert.deepEqual(statusMap["1"], {status: STATUS.registered, uuids: ["a"], count: 1});
        assert.deepEqual(statusMap["2"], {status: STATUS.duplicate, uuids: ["b", "c"], count: 2});
        assert.equal(duplicateCount(statusMap), 1);
    });

    it("skips subjects without a house number", () => {
        assert.deepEqual(buildStatusMap([subject("x", ""), subject("y", null)]), {});
    });
});

describe("buildFilterCatalog", () => {
    const statusMap = buildStatusMap(subjects);

    it("offers a filter per coded question that has data in this slum, plus duplicates, in form order", () => {
        const {filters} = buildFilterCatalog({concepts: [OCCUPANCY, TOILET], records, conceptService, statusMap});
        assert.deepEqual(filters.map(f => f.key), [DUPLICATES_FILTER_KEY, TOILET.uuid]);
        assert.equal(filters[1].count, 3);
        assert.equal(filters[0].count, 1);
    });

    it("has no duplicates filter when there are none", () => {
        const {filters} = buildFilterCatalog({concepts: [TOILET], records: [records[0]], conceptService,
            statusMap: buildStatusMap([subjects[0]])});
        assert.deepEqual(filters.map(f => f.key), [TOILET.uuid]);
    });

    it("hides answer filters from users whose groups may not view the subject type", () => {
        const {filters} = buildFilterCatalog({concepts: [TOILET], records, conceptService, statusMap,
            canViewAnswers: false});
        assert.deepEqual(filters.map(f => f.key), [DUPLICATES_FILTER_KEY]);
    });

    it("touches no Realm: it only counts what the sweep already gathered", () => {
        const {filters} = buildFilterCatalog({concepts: [TOILET], records: [], conceptService, statusMap: {}});
        assert.deepEqual(filters, []);
    });
});

// Which concepts are offered, and therefore which observations the sweep has to read at all.
describe("chosenConcepts", () => {
    it("offers only what the admin ticked, in that order", () => {
        const chosen = chosenConcepts([TOILET, OCCUPANCY],
            [{concept_uuid: OCCUPANCY.uuid, concept_name: OCCUPANCY.name}]);
        assert.deepEqual(chosen.map(c => c.uuid), [OCCUPANCY.uuid],
            "a question nobody ticked is neither offered nor read by the sweep");
    });

    it("matches a chosen concept by name when the server has no uuid for it", () => {
        const chosen = chosenConcepts([OCCUPANCY, TOILET],
            [{concept_uuid: "", concept_name: " do you have a toilet at home? "}]);
        assert.equal(chosen[0].uuid, TOILET.uuid);
    });

    it("offers every concept when the server has chosen none", () => {
        assert.deepEqual(chosenConcepts([TOILET, OCCUPANCY], []).map(c => c.uuid), [TOILET.uuid, OCCUPANCY.uuid]);
    });
});

describe("canViewSubjectType", () => {
    const subjectType = {uuid: "st-1"};
    it("is true for users with all privileges", () => {
        assert.isTrue(canViewSubjectType({hasAllPrivileges: () => true}, subjectType));
    });
    it("otherwise needs the view-subject privilege for that subject type", () => {
        const service = {hasAllPrivileges: () => false, allowedEntityTypeUUIDListForCriteria: () => ["st-2"]};
        assert.isFalse(canViewSubjectType(service, subjectType));
        service.allowedEntityTypeUUIDListForCriteria = () => ["st-1", "st-2"];
        assert.isTrue(canViewSubjectType(service, subjectType));
    });
});

describe("codedConceptsOnForm", () => {
    it("takes top-level coded questions of the form, once each", () => {
        const form = {getFormElementsOfType: type => type === Concept.dataType.Coded ? [
            {concept: TOILET}, {concept: OCCUPANCY}, {concept: TOILET}, {concept: OCCUPANCY, groupUuid: "qg-1"},
        ] : []};
        assert.deepEqual(codedConceptsOnForm(form).map(c => c.uuid), [TOILET.uuid, OCCUPANCY.uuid]);
        assert.deepEqual(codedConceptsOnForm(null), []);
    });
});

describe("codedConceptsOnForms", () => {
    const form = (...concepts) => ({getFormElementsOfType: () => concepts.map(concept => ({concept}))});
    it("unions the coded concepts of every form, keeping each concept once in first-seen order", () => {
        const concepts = codedConceptsOnForms([form(TOILET, OCCUPANCY), null, form(OCCUPANCY, {uuid: "x", name: "X"})]);
        assert.deepEqual(concepts.map(c => c.uuid), [TOILET.uuid, OCCUPANCY.uuid, "x"]);
    });
});

describe("applyConceptFilter", () => {
    it("maps each structure to its answer and colours answers in concept order", () => {
        const {answerByKey, answerColors} = applyConceptFilter({records, concept: TOILET, conceptService});
        assert.deepEqual(answerByKey, {"1": "No", "2": "Yes"});
        assert.deepEqual(answerColors, {Yes: ANSWER_PALETTE[0], No: ANSWER_PALETTE[1]});
    });

    it("leaves structures without an answer out of the map", () => {
        assert.notProperty(applyConceptFilter({records, concept: TOILET, conceptService}).answerByKey, "3");
    });

    it("gives a house with several households the first one's answer", () => {
        const twice = [record("5", {[TOILET.uuid]: YES}), record("5", {[TOILET.uuid]: NO})];
        assert.deepEqual(applyConceptFilter({records: twice, concept: TOILET, conceptService}).answerByKey,
            {"5": "Yes"});
    });

    it("colours answers the GIS server has a filter for in the website's colour", () => {
        const filterStyles = [{name: "Has toilet", concepts: [TOILET.name], answers: ["yes"], polycolor: "#00AA00", linecolor: null}];
        const {answerColors} = applyFilter({kind: "concept", concept: TOILET},
            {records, conceptService, statusMap: {}, filterStyles});
        assert.deepEqual(answerColors, {Yes: "#00AA00", No: ANSWER_PALETTE[0]});
    });
});

describe("applyDuplicateFilter", () => {
    it("labels duplicate structures by how many households share them", () => {
        const many = [...subjects, subject("e", "1"), subject("f", "01")];
        const {answerByKey, answerColors} = applyDuplicateFilter(buildStatusMap(many));
        assert.deepEqual(answerByKey, {"1": "3 registrations", "2": "2 registrations"});
        assert.deepEqual(_.keys(answerColors), ["2 registrations", "3 registrations"]);
    });

    it("dispatches by filter kind", () => {
        const statusMap = buildStatusMap(subjects);
        assert.deepEqual(applyFilter({kind: "duplicates"}, {records, conceptService, statusMap}).answerByKey,
            {"2": "2 registrations"});
        assert.deepEqual(applyFilter({kind: "concept", concept: TOILET}, {records, conceptService, statusMap}).answerByKey,
            {"1": "No", "2": "Yes"});
    });
});

describe("statusCounts", () => {
    const statusMap = {
        "1": {status: "registered", uuids: ["a"], count: 1},
        "2": {status: "duplicate", uuids: ["b", "c"], count: 2},
        "77": {status: "registered", uuids: ["d"], count: 1},   // household no structure covers
    };

    it("counts the structures the map draws, in each colour", () => {
        assert.deepEqual(statusCounts(statusMap, ["1", "2", "3", "4"]), {notSurveyed: 2, registered: 1, duplicate: 1});
    });

    it("ignores households that are not on the map", () => {
        assert.equal(statusCounts(statusMap, ["1", "2"]).registered, 1);
    });

    it("is all zeroes when the map has no structures", () => {
        assert.deepEqual(statusCounts(statusMap, []), {notSurveyed: 0, registered: 0, duplicate: 0});
    });
});

describe("answerCounts", () => {
    const statusMap = {"1": {count: 1}, "2": {count: 1}, "3": {count: 1}, "77": {count: 1}};
    const answerByKey = {"1": "Yes", "2": "Yes", "3": "No", "77": "Yes"};

    it("counts one per answer, and both greys the map draws", () => {
        // 4 and 5 are registered but unanswered; 6 has nobody on it.
        const counts = answerCounts(answerByKey, {...statusMap, "4": {count: 1}, "5": {count: 1}}, ["1", "2", "3", "4", "5", "6"]);
        assert.deepEqual(counts, {Yes: 2, No: 1, noData: 2, filteredOut: 1});
    });

    it("does not count an answer belonging to a household off the map", () => {
        assert.equal(answerCounts(answerByKey, statusMap, ["1", "2", "3"]).Yes, 2);
    });
});

// The custom filters are evaluated against the form records the screen builds from Realm, so
// buildFilterCatalog is handed them rather than building them itself.
describe("buildFilterCatalog with custom filters", () => {
    const WATER = "enc:Household:Water";
    const customDefinitions = parseDefinitions({custom_filters: {
        forms: [{id: WATER, label: "Water encounter", kind: "enc", subject_type: "Household", program: "",
                 encounter_type: "Water", required: true, rollup: "household",
                 default_window: "overall", colors: {filled: "#1F8A4C", absent: "#C0392B"}}],
        completeness: {label: "Required forms", default_window: "overall"},
        date_presets: [],
    }});

    const statusMap = buildStatusMap(subjects);
    // One sweep gathered both families: the answers and the form entry sit on the same record.
    const swept = [
        record("1", {[TOILET.uuid]: NO},
            {forms: {[WATER]: {filled: true, date: Date.now(), filledBy: "asha.k", count: 1, dates: {}}}}),
        record("3", {}, {forms: {}}),
    ];

    it("offers them alongside the concept filters, off the same records", () => {
        const {filters} = buildFilterCatalog({concepts: [TOILET], records: swept, conceptService, statusMap,
            customDefinitions});
        assert.include(filters.map(f => f.key), `${KIND.completion}:${WATER}`);
        assert.include(filters.map(f => f.key), TOILET.uuid);
    });

    it("lists what work is outstanding before what households answered", () => {
        const {filters} = buildFilterCatalog({concepts: [TOILET], records: swept, conceptService, statusMap,
            customDefinitions});
        const kinds = filters.map(f => f.kind);
        assert.isBelow(kinds.indexOf(KIND.completion), kinds.indexOf("concept"),
            "a completion filter must come before the first concept filter");
    });

    it("applies one through applyFilter", () => {
        const {filters} = buildFilterCatalog({concepts: [TOILET], records: swept, conceptService, statusMap,
            customDefinitions});
        const filter = _.find(filters, {key: `${KIND.completion}:${WATER}`});
        const {answerByKey} = applyFilter(filter, {records: swept, customDefinitions, window: null, conceptService, statusMap});
        assert.deepEqual(answerByKey, {"1": FILLED, "3": NOT_FILLED});
    });

    it("offers none of them to a user who may not view the subject type", () => {
        const {filters} = buildFilterCatalog({concepts: [TOILET], records: swept, conceptService, statusMap,
            customDefinitions, canViewAnswers: false});
        assert.deepEqual(filters.filter(f => f.kind !== "duplicates"), []);
    });

    it("behaves exactly as before for a payload with no custom filters", () => {
        const before = buildFilterCatalog({concepts: [TOILET], records, conceptService, statusMap});
        assert.deepEqual(before.filters.map(f => f.key), [DUPLICATES_FILTER_KEY, TOILET.uuid]);
    });
});

describe("buildFilterCatalog with a menu and rule filters", () => {
    const WATER = "enc:Household:Water";
    const block = menu => parseDefinitions({custom_filters: {
        forms: [{id: WATER, label: "Water", kind: "enc", subject_type: "Household", program: "",
                 encounter_type: "Water", required: true, rollup: "household",
                 default_window: "overall", colors: {filled: "#1F8A4C", absent: "#C0392B"}}],
        completeness: {label: "Required forms", default_window: "overall"},
        date_presets: [],
        rule_filters: [{id: "rule:1", label: "Toilet needed", rows: [
            {label: "No toilet", color: "#C0392B", all: [{type: "answer", concept_uuid: TOILET.uuid, op: "in", answers: ["No"]}]}]}],
        menu,
    }});
    const statusMap = buildStatusMap(subjects);
    const answerName = uuid => _.get(conceptService.getConceptByUUID(uuid), "name", null);
    const build = menu => buildFilterCatalog({concepts: [TOILET], records, statusMap, customDefinitions: block(menu), answerName});

    it("keeps the app's own order when the server sends no menu", () => {
        assert.deepEqual(build(undefined).filters.map(f => f.label),
            ["Duplicates", "Water", "Required forms", "Toilet needed", TOILET.name]);
    });

    it("counts a rule filter by the answer names the concepts carry", () => {
        assert.include(_.find(build(undefined).filters, {key: "rule:1"}), {count: 1, kind: KIND.rule});
    });

    it("arranges, renames and hides by the menu", () => {
        const {filters} = build([
            {key: `concept:${TOILET.uuid}`, label: "Toilet at home", heading: "Sanitation", show: true},
            {key: "rule:1", label: "", heading: "Sanitation", show: true},
            {key: "required", label: "", heading: "", show: false},
            {key: "duplicates", label: "", heading: "", show: true},
        ]);
        assert.deepEqual(filters.map(f => f.label), ["Toilet at home", "Toilet needed", "Duplicates", "Water"]);
        assert.deepEqual(filters.slice(0, 2).map(f => f.heading), ["Sanitation", "Sanitation"]);
    });

    it("applies a rule filter through applyFilter, naming answers with the concept service", () => {
        const customDefinitions = block(undefined);
        const filter = _.find(build(undefined).filters, {key: "rule:1"});
        const {answerByKey, answerColors} = applyFilter(filter, {records, customDefinitions, window: null, conceptService, statusMap});
        assert.deepEqual(answerByKey, {1: "No toilet"});
        assert.deepEqual(answerColors, {"No toilet": "#C0392B"});
    });
});

describe("conceptsOnForm", () => {
    const {conceptsOnForm, conceptsOnForms} = require("../../src/gis/mapData");
    const NUMBER = {uuid: "n-uuid", name: "Members", datatype: Concept.dataType.Numeric};
    const DATE = {uuid: "d-uuid", name: "Agreement", datatype: Concept.dataType.Date};
    const form = {formElementGroups: [
        {voided: false, formElements: [{concept: TOILET}, {concept: NUMBER}, {concept: DATE, voided: true}]},
        {voided: false, formElements: [{concept: DATE}, {concept: TOILET}, {concept: OCCUPANCY, groupUuid: "qg-1"}]},
        {voided: true, formElements: [{concept: OCCUPANCY}]},
    ]};

    it("takes the top-level questions of every type, once each, leaving out what is voided", () => {
        assert.deepEqual(conceptsOnForm(form).map(c => c.uuid), [TOILET.uuid, NUMBER.uuid, DATE.uuid]);
        assert.deepEqual(conceptsOnForm(null), []);
    });

    it("unions several forms", () => {
        const other = {formElementGroups: [{formElements: [{concept: OCCUPANCY}, {concept: NUMBER}]}]};
        assert.deepEqual(conceptsOnForms([form, null, other]).map(c => c.uuid), [TOILET.uuid, NUMBER.uuid, DATE.uuid, OCCUPANCY.uuid]);
    });
});

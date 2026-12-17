import {assert} from "chai";
import {
    applyRuleFilter, parseRuleFilters, readableRuleFilters, ruleConceptUuids, usableRuleFilters,
} from "../../src/gis/ruleFilters";

const SANITATION = "enc:Household:Sanitation";
const DAILY = "penc:Household:Sanitation program:Daily Reporting";
const FOLLOW_UP_FORM = "penc:Family Member:Menstrual hygiene:Menstrual hygiene Follow-up";
const ENROLMENT = "enrol:Family Member:Menstrual hygiene";
const TOILET = "c-toilet", MEMBERS = "c-members", AGREEMENT = "c-agreement", COMPLETE = "c-complete",
    CANCEL = "c-cancel", USED = "c-used", CUP_DATE = "c-cup-date", OWNER = "c-owner";
const YES = "a-yes", NO = "a-no";

const DAY = 86400000;
const time = text => new Date(text).getTime();
const NOW = time("2026-12-17T10:00:00");

const answerName = uuid => ({[YES]: "Yes", [NO]: "No"}[uuid] || null);

const definitions = {
    forms: [
        {id: SANITATION, label: "Sanitation", rollup: "household"},
        {id: DAILY, label: "Toilet (old form)", rollup: "household", anchor_concept_uuid: AGREEMENT},
        {id: ENROLMENT, label: "Menstrual hygiene", rollup: "member", anchor_concept_uuid: CUP_DATE},
        {id: FOLLOW_UP_FORM, label: "Menstrual hygiene Follow-up", rollup: "member"},
    ],
    stages: [
        {id: "stage:1", form_id: DAILY, label: "Agreement done", concept_uuid: AGREEMENT, kind: "progress", order: 0},
        {id: "stage:2", form_id: DAILY, label: "Toilet complete", concept_uuid: COMPLETE, kind: "progress", order: 60},
        {id: "stage:3", form_id: DAILY, label: "Agreement cancelled", concept_uuid: CANCEL, kind: "cancelled", order: 90},
    ],
    followUps: [{
        id: "followup:1", label: "Cup follow-up", form_id: FOLLOW_UP_FORM, rollup: "member",
        concept_uuid: USED, positive: ["Yes"], done_after: 2, stop_after: 3,
        stop_label: "Take cup back", done_label: "Done - using cup",
        starts_with_form_id: ENROLMENT, starts_with_date_concept_uuid: CUP_DATE,
    }],
};

const house = (key, {answers = {}, forms = {}, members = []} = {}) =>
    ({key, uuid: `h-${key}`, occupancy: null, answers, forms, members});

const filled = (date, dates = {}) => ({filled: true, date: time(date), filledBy: null, count: 1, dates});

const answer = (concept_uuid, op, answers = []) => ({type: "answer", concept_uuid, op, answers});

const one = (condition, color = "#C0392B") => ({id: "rule:1", label: "Test", rows: [{label: "Match", color, all: [condition]}]});

const matched = (condition, records) =>
    Object.keys(applyRuleFilter({records, filter: one(condition), definitions, now: NOW, answerName}).answerByKey).sort();

describe("applyRuleFilter - answers", () => {
    const records = [
        house("1", {answers: {[TOILET]: YES}}),
        house("2", {answers: {[TOILET]: NO}}),
        house("3"),
    ];

    it("matches a coded answer by the name its concept carries", () => {
        assert.deepEqual(matched(answer(TOILET, "in", ["Yes"]), records), ["1"]);
        assert.deepEqual(matched(answer(TOILET, "in", ["yes ", "No"]), records), ["1", "2"]);
    });

    it("counts a house with no answer as not being that answer", () => {
        assert.deepEqual(matched(answer(TOILET, "not_in", ["Yes"]), records), ["2", "3"]);
    });

    it("tells answered from not answered", () => {
        assert.deepEqual(matched(answer(TOILET, "answered"), records), ["1", "2"]);
        assert.deepEqual(matched(answer(TOILET, "unanswered"), records), ["3"]);
    });

    it("matches a multi-select when any chosen answer is wanted", () => {
        const several = [house("1", {answers: {[TOILET]: [NO, YES]}}), house("2", {answers: {[TOILET]: [NO]}})];
        assert.deepEqual(matched(answer(TOILET, "in", ["Yes"]), several), ["1"]);
        assert.deepEqual(matched(answer(TOILET, "not_in", ["Yes"]), several), ["2"]);
    });

    it("compares text as it was typed", () => {
        const named = [house("1", {answers: {[OWNER]: "Asha"}}), house("2", {answers: {[OWNER]: "Meena"}})];
        assert.deepEqual(matched(answer(OWNER, "in", ["asha"]), named), ["1"]);
    });

    it("works without a way to name answers, on the stored value", () => {
        const result = applyRuleFilter({records: [house("1", {answers: {[OWNER]: "Asha"}})],
            filter: one(answer(OWNER, "in", ["Asha"])), definitions, now: NOW});
        assert.deepEqual(result.answerByKey, {1: "Match"});
    });
});

describe("applyRuleFilter - numbers and dates", () => {
    const number = (op, value) => ({type: "number", concept_uuid: MEMBERS, op, value});
    const date = (op, value) => ({type: "date", concept_uuid: AGREEMENT, op, value});

    it("compares numbers, and never matches a house without one", () => {
        const records = [house("1", {answers: {[MEMBERS]: 3}}), house("2", {answers: {[MEMBERS]: 5}}),
            house("3", {answers: {[MEMBERS]: "7"}}), house("4")];
        assert.deepEqual(matched(number("gt", 5), records), ["3"]);
        assert.deepEqual(matched(number("gte", 5), records), ["2", "3"]);
        assert.deepEqual(matched(number("lt", 5), records), ["1"]);
        assert.deepEqual(matched(number("lte", 5), records), ["1", "2"]);
        assert.deepEqual(matched(number("eq", 5), records), ["2"]);
    });

    it("compares a date answer with a day, whole days on both sides", () => {
        const records = [
            house("1", {answers: {[AGREEMENT]: new Date("2026-03-31T18:00:00")}}),
            house("2", {answers: {[AGREEMENT]: "2026-04-01T09:00:00"}}),   // as read back from the stored file
            house("3", {answers: {[AGREEMENT]: time("2026-04-02T00:30:00")}}),
            house("4"),
        ];
        assert.deepEqual(matched(date("before", "2026-04-01"), records), ["1"]);
        assert.deepEqual(matched(date("after", "2026-04-01"), records), ["3"]);
    });

    it("measures days back from now", () => {
        const records = [
            house("1", {answers: {[AGREEMENT]: NOW - 10 * DAY}}),
            house("2", {answers: {[AGREEMENT]: NOW - 40 * DAY}}),
            house("3", {answers: {[AGREEMENT]: NOW + 5 * DAY}}),
            house("4"),
        ];
        assert.deepEqual(matched(date("within_days", 30), records), ["1"]);
        assert.deepEqual(matched(date("older_days", 30), records), ["2"]);
    });
});

describe("applyRuleFilter - forms", () => {
    const form = (form_id, op) => ({type: "form", form_id, op});
    const records = [
        house("1", {forms: {[SANITATION]: filled("2026-12-10")}}),
        house("2", {forms: {[SANITATION]: {filled: false, date: null, count: 1, dates: {}}}}),
        house("3"),
    ];

    it("tells a filled form from one that is not", () => {
        assert.deepEqual(matched(form(SANITATION, "filled"), records), ["1"]);
        assert.deepEqual(matched(form(SANITATION, "not_filled"), records), ["2", "3"]);
    });

    it("takes a member's form as filled when any member has it", () => {
        const withMembers = [
            house("1", {members: [{uuid: "m1", forms: {}}, {uuid: "m2", forms: {[ENROLMENT]: filled("2026-06-01")}}]}),
            house("2", {members: [{uuid: "m3", forms: {}}]}),
        ];
        assert.deepEqual(matched(form(ENROLMENT, "filled"), withMembers), ["1"]);
        assert.deepEqual(matched(form(ENROLMENT, "not_filled"), withMembers), ["2"]);
    });

    it("dates a form by its visit", () => {
        const when = (op, value) => ({type: "form_date", form_id: SANITATION, op, value});
        const dated = [house("1", {forms: {[SANITATION]: filled(new Date(NOW - 5 * DAY).toISOString())}}),
            house("2", {forms: {[SANITATION]: filled(new Date(NOW - 100 * DAY).toISOString())}}), house("3")];
        assert.deepEqual(matched(when("within_days", 30), dated), ["1"]);
        assert.deepEqual(matched(when("older_days", 90), dated), ["2"]);
        assert.deepEqual(matched(when("before", "2026-10-01"), dated), ["2"]);
    });

    it("dates a form by its date question when it has one", () => {
        const when = {type: "form_date", form_id: DAILY, op: "older_days", value: 30};
        const dated = [
            house("1", {forms: {[DAILY]: filled("2026-12-16", {[AGREEMENT]: NOW - 60 * DAY})}}),
            house("2", {forms: {[DAILY]: filled("2026-01-01", {[AGREEMENT]: NOW - 2 * DAY})}}),
        ];
        assert.deepEqual(matched(when, dated), ["1"]);
    });
});

describe("applyRuleFilter - stages and follow-ups", () => {
    const stage = (op, ...stages) => ({type: "stage", form_id: DAILY, op, stages});
    const records = [
        house("1", {forms: {[DAILY]: filled("2026-05-01", {[AGREEMENT]: time("2026-05-01")})}}),
        house("2", {forms: {[DAILY]: filled("2026-08-01", {[AGREEMENT]: time("2026-05-01"), [COMPLETE]: time("2026-08-01")})}}),
        house("3", {forms: {[DAILY]: filled("2026-06-01", {[AGREEMENT]: time("2026-05-01"), [CANCEL]: time("2026-06-01")})}}),
        house("4"),
    ];

    it("matches the stage a house has got to", () => {
        assert.deepEqual(matched(stage("in", "Agreement done"), records), ["1"]);
        assert.deepEqual(matched(stage("in", "Agreement done", "Agreement cancelled"), records), ["1", "3"]);
        assert.deepEqual(matched(stage("not_in", "Toilet complete"), records), ["1", "3", "4"]);
    });

    it("counts a later stage as having reached an earlier one, but not a cancelled agreement", () => {
        assert.deepEqual(matched(stage("reached", "Agreement done"), records), ["1", "2"]);
        assert.deepEqual(matched(stage("reached", "Toilet complete"), records), ["2"]);
        assert.deepEqual(matched(stage("not_reached", "Toilet complete"), records), ["1", "3", "4"]);
    });

    it("matches the state of a follow-up", () => {
        const visit = (daysAgo, used) => ({date: NOW - daysAgo * DAY, answers: {[USED]: used}});
        const member = history => ({uuid: "m", forms: {
            [ENROLMENT]: filled("2026-01-01", {[CUP_DATE]: time("2026-01-01")}),
            [FOLLOW_UP_FORM]: {filled: true, date: NOW, count: history.length, dates: {}, history},
        }});
        const followed = [
            house("1", {members: [member([visit(90, "No"), visit(60, "No"), visit(30, "No")])]}),
            house("2", {members: [member([visit(60, "Yes"), visit(30, "Yes")])]}),
            house("3"),
        ];
        const state = (op, ...states) => ({type: "follow_up", rule_id: "followup:1", op, states});
        assert.deepEqual(matched(state("in", "Take cup back"), followed), ["1"]);
        assert.deepEqual(matched(state("in", "Done - using cup", "Take cup back"), followed), ["1", "2"]);
        assert.deepEqual(matched(state("not_in", "Take cup back"), followed), ["2", "3"]);
    });
});

describe("applyRuleFilter - legend rows", () => {
    const records = [
        house("1", {answers: {[TOILET]: NO}, forms: {[SANITATION]: filled("2026-12-10")}}),
        house("2", {answers: {[TOILET]: YES}, forms: {[SANITATION]: filled("2026-12-10")}}),
        house("3", {answers: {[TOILET]: NO}}),
        house("4"),
    ];
    const noToilet = answer(TOILET, "in", ["No"]);
    const surveyed = {type: "form", form_id: SANITATION, op: "filled"};

    it("needs every condition of a row", () => {
        const filter = {id: "rule:1", label: "Needs a toilet", rows: [{label: "No toilet", color: "#C0392B", all: [surveyed, noToilet]}]};
        assert.deepEqual(applyRuleFilter({records, filter, definitions, now: NOW, answerName}).answerByKey, {1: "No toilet"});
    });

    it("gives a house to the first row it meets, and a blank row takes what is left", () => {
        const filter = {id: "rule:1", label: "Toilets", rows: [
            {label: "No toilet", color: "#C0392B", all: [noToilet]},
            {label: "Surveyed", color: "#1F8A4C", all: [surveyed]},
            {label: "Everything else", color: "#999999", all: []},
        ]};
        const result = applyRuleFilter({records, filter, definitions, now: NOW, answerName});
        assert.deepEqual(result.answerByKey, {1: "No toilet", 2: "Surveyed", 3: "No toilet", 4: "Everything else"});
        assert.deepEqual(result.answerColors, {"No toilet": "#C0392B", "Surveyed": "#1F8A4C", "Everything else": "#999999"});
    });

    it("leaves a house that meets no row uncoloured", () => {
        const filter = {id: "rule:1", label: "Toilets", rows: [{label: "No toilet", color: "#C0392B", all: [noToilet]}]};
        assert.hasAllKeys(applyRuleFilter({records, filter, definitions, now: NOW, answerName}).answerByKey, ["1", "3"]);
    });

    it("lets two rows share a label, which reads as either one or the other", () => {
        const filter = {id: "rule:1", label: "Toilets", rows: [
            {label: "To visit", color: "#C0392B", all: [noToilet]},
            {label: "To visit", color: "#C0392B", all: [{type: "form", form_id: SANITATION, op: "not_filled"}]},
        ]};
        const result = applyRuleFilter({records, filter, definitions, now: NOW, answerName});
        assert.deepEqual(result.answerByKey, {1: "To visit", 3: "To visit", 4: "To visit"});
        assert.deepEqual(result.answerColors, {"To visit": "#C0392B"});
    });

    it("takes the first household on a structure registered twice", () => {
        const twice = [house("1", {answers: {[TOILET]: YES}}), house("1", {answers: {[TOILET]: NO}})];
        const filter = {id: "rule:1", label: "Toilets", rows: [
            {label: "No toilet", color: "#C0392B", all: [noToilet]}, {label: "Other", color: "#999999", all: []}]};
        assert.deepEqual(applyRuleFilter({records: twice, filter, definitions, now: NOW, answerName}).answerByKey, {1: "Other"});
    });
});

describe("parseRuleFilters", () => {
    const good = {id: "rule:1", label: "Stuck", rows: [{label: "Stuck", color: "#C0392B", all: [answer(TOILET, "in", ["No"])]}]};

    it("keeps a filter with rows it can evaluate", () => {
        assert.deepEqual(parseRuleFilters([good]), [good]);
    });

    it("is empty for a server that sends none", () => {
        assert.deepEqual(parseRuleFilters(undefined), []);
    });

    it("drops a filter whole when a newer server sends a condition this build does not know", () => {
        const newer = {id: "rule:2", label: "Newer", rows: [
            {label: "A", all: [answer(TOILET, "in", ["No"])]},
            {label: "B", all: [{type: "weather", op: "raining"}]}]};
        const oddOp = {id: "rule:3", label: "Odd", rows: [{label: "A", all: [{type: "form", form_id: SANITATION, op: "half_filled"}]}]};
        assert.deepEqual(parseRuleFilters([good, newer, oddOp]), [good]);
    });

    it("drops a filter without an id, a label or rows", () => {
        assert.deepEqual(parseRuleFilters([{id: "rule:4", label: "Empty", rows: []}, {label: "No id", rows: good.rows},
            {id: "rule:5", rows: good.rows}]), []);
    });
});

describe("what a rule filter needs", () => {
    const stuck = {id: "rule:1", label: "Stuck", rows: [
        {label: "Stuck", all: [{type: "form", form_id: DAILY, op: "filled"}, answer(TOILET, "not_in", ["Yes"]),
            {type: "date", concept_uuid: AGREEMENT, op: "older_days", value: 30}]},
        {label: "Done", all: [{type: "stage", form_id: DAILY, op: "reached", stages: ["Toilet complete"]}]},
    ]};
    const cups = {id: "rule:2", label: "Cups", rows: [
        {label: "Back", all: [{type: "follow_up", rule_id: "followup:1", op: "in", states: ["Take cup back"]}]}]};
    const large = {id: "rule:3", label: "Large", rows: [{label: "Large", all: [{type: "number", concept_uuid: MEMBERS, op: "gt", value: 5}]}]};

    it("lists the questions the sweep has to read", () => {
        assert.sameMembers(ruleConceptUuids([stuck, cups, large]), [TOILET, AGREEMENT, MEMBERS]);
    });

    it("keeps a filter only when every form, stage and follow-up it names is there", () => {
        const all = {formIds: new Set([DAILY]), stageFormIds: new Set([DAILY]), followUpIds: new Set(["followup:1"])};
        assert.deepEqual(usableRuleFilters([stuck, cups, large], all), [stuck, cups, large]);
        assert.deepEqual(usableRuleFilters([stuck, cups, large], {...all, formIds: new Set()}), [cups, large]);
        assert.deepEqual(usableRuleFilters([stuck, cups, large], {...all, stageFormIds: new Set()}), [cups, large]);
        assert.deepEqual(usableRuleFilters([stuck, cups, large], {...all, followUpIds: new Set()}), [stuck, large]);
    });

    it("keeps a filter only when the worker may read every question it asks", () => {
        assert.deepEqual(readableRuleFilters([stuck, cups, large], new Set([TOILET, AGREEMENT])), [stuck, cups]);
        assert.deepEqual(readableRuleFilters([stuck, cups, large], new Set([MEMBERS])), [cups, large]);
    });
});

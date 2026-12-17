import _ from "lodash";
import {assert} from "chai";
import {buildRecords, dateConceptsByForm, formId} from "../../src/gis/formRecords";
import {RANK} from "../../src/gis/householdSweep";

const AGREEMENT = "c-agreement", CEMENT = "c-cement", CUP = "c-cup";
const WATER = "enc:Household:Water";
const DAILY = "penc:Household:Sanitation program:Daily Reporting";
const MHM = "enrol:Family Member:Menstrual hygiene";

const DEFINITIONS = {
    forms: [
        {id: WATER, kind: "enc", subject_type: "Household", encounter_type: "Water"},
        {id: DAILY, kind: "penc", subject_type: "Household", program: "Sanitation program",
         encounter_type: "Daily Reporting", anchor_concept_uuid: AGREEMENT},
        {id: MHM, kind: "enrol", subject_type: "Family Member", program: "Menstrual hygiene",
         anchor_concept_uuid: CUP, rollup: "member"},
    ],
    stages: [{form_id: DAILY, concept_uuid: CEMENT}],
};

const time = text => new Date(text).getTime();

function subject(uuid, firstName, extra = {}) {
    return {uuid, firstName, subjectType: "Household", registrationDate: time("2024-01-15"),
        occupancy: null, dates: {}, answers: {}, ...extra};
}

function visit(subjectUuid, id, {date = "2026-05-02", cancelDate = null, filledBy = null, dates = {},
                                answers = {}, rank = RANK.visit} = {}) {
    return {subject: subjectUuid, id, rank, date: date ? time(date) : null,
        cancelDate: cancelDate ? time(cancelDate) : null, filledBy, answers,
        dates: _.mapValues(dates, value => time(value))};
}

const records = args => buildRecords({definitions: DEFINITIONS, memberLinks: [], ...args});

describe("formId", () => {
    it("joins the parts the server keys its definitions by and drops the empty ones", () => {
        assert.equal(formId("enc", "Household", "Water"), WATER);
        assert.equal(formId("enrol", "Family Member", "Menstrual hygiene"), MHM);
        assert.equal(formId("reg", "Household", "", null), "reg:Household");
    });
});

describe("dateConceptsByForm", () => {
    it("collects the anchor and stage concepts of each form", () => {
        const byForm = dateConceptsByForm(DEFINITIONS);
        assert.deepEqual([...byForm[DAILY]], [AGREEMENT, CEMENT]);
        assert.deepEqual([...byForm[MHM]], [CUP]);
        assert.isUndefined(byForm[WATER]);
    });

    it("is empty for definitions without dates", () => {
        assert.deepEqual(dateConceptsByForm({forms: [{id: WATER}]}), {});
        assert.deepEqual(dateConceptsByForm(), {});
    });
});

describe("buildRecords", () => {
    it("keys each household by its normalised house number", async () => {
        const out = await records({subjects: [subject("a", "0042"), subject("b", "7")], visits: []});
        assert.deepEqual(_.map(out, "key"), ["42", "7"]);
    });

    it("marks a form filled from a visit that carries its own date", async () => {
        const out = await records({subjects: [subject("a", "1")], visits: [visit("a", WATER)]});
        assert.isTrue(out[0].forms[WATER].filled);
    });

    it("does not mark a cancelled visit filled", async () => {
        const out = await records({subjects: [subject("a", "1")],
            visits: [visit("a", WATER, {cancelDate: "2026-05-03"})]});
        assert.isFalse(out[0].forms[WATER].filled);
        assert.equal(out[0].forms[WATER].count, 1);
    });

    it("does not mark a scheduled visit filled", async () => {
        const out = await records({subjects: [subject("a", "1")], visits: [visit("a", WATER, {date: null})]});
        assert.isFalse(out[0].forms[WATER].filled);
    });

    it("leaves a form the household never filled out of the record", async () => {
        const out = await records({subjects: [subject("a", "1")], visits: []});
        assert.deepEqual(out[0].forms, {});
    });

    it("ignores a form the definitions never mention", async () => {
        const out = await records({subjects: [subject("a", "1")],
            visits: [visit("a", "enc:Household:Monitoring Form"), visit("a", WATER)]});
        assert.deepEqual(_.keys(out[0].forms), [WATER]);
    });

    it("keeps the user who filled the newest visit", async () => {
        const out = await records({subjects: [subject("a", "1")], visits: [
            visit("a", WATER, {date: "2026-01-01", filledBy: "old.user"}),
            visit("a", WATER, {date: "2026-06-01", filledBy: "asha.k"}),
        ]});
        assert.equal(out[0].forms[WATER].filledBy, "asha.k");
        assert.equal(out[0].forms[WATER].date, time("2026-06-01"));
        assert.equal(out[0].forms[WATER].count, 2);
    });

    it("merges the date answers of several visits of the same form", async () => {
        const out = await records({subjects: [subject("a", "1")], visits: [
            visit("a", DAILY, {date: "2026-05-01", dates: {[AGREEMENT]: "2026-05-01"}}),
            visit("a", DAILY, {date: "2026-07-01", dates: {[CEMENT]: "2026-07-01"}}),
        ]});
        const entry = out[0].forms[DAILY];
        assert.equal(entry.dates[AGREEMENT], time("2026-05-01"));
        assert.equal(entry.dates[CEMENT], time("2026-07-01"));
    });

    it("records the registration only when a filter asks about it", async () => {
        const without = await records({subjects: [subject("a", "1")], visits: []});
        assert.isUndefined(without[0].forms["reg:Household"]);
        const defs = {forms: [{id: "reg:Household", kind: "reg", subject_type: "Household"}], stages: []};
        const with_ = await buildRecords({subjects: [subject("a", "1")], visits: [], definitions: defs});
        assert.isTrue(with_[0].forms["reg:Household"].filled);
        assert.equal(with_[0].forms["reg:Household"].date, time("2024-01-15"));
    });

    it("hangs each household's members off it, with their own forms", async () => {
        const out = await records({
            subjects: [subject("hh", "1")],
            visits: [visit("m1", MHM, {dates: {[CUP]: "2026-08-08"}}), visit("m2", MHM, {date: null})],
            memberLinks: [{group: "hh", member: "m1"}, {group: "hh", member: "m2"}],
        });
        assert.equal(out[0].members.length, 2);
        assert.isTrue(out[0].members[0].forms[MHM].filled);
        assert.equal(out[0].members[0].forms[MHM].dates[CUP], time("2026-08-08"));
        assert.isFalse(out[0].members[1].forms[MHM].filled);
    });

    it("carries the occupancy answer so the filters can honour it", async () => {
        const out = await records({subjects: [subject("a", "1", {occupancy: "Occupied house"})], visits: []});
        assert.equal(out[0].occupancy, "Occupied house");
    });

    it("yields to the UI between chunks", async () => {
        let yields = 0;
        const subjects = _.times(7, i => subject("s" + i, String(i + 1)));
        await buildRecords({subjects, visits: [], definitions: DEFINITIONS, chunk: 3,
            yieldFn: async () => { yields++; }});
        assert.equal(yields, Math.ceil(subjects.length / 3) - 1);
    });
});

// One sweep gathers the answer filters' data too. Where an answer was recorded decides which one
// wins, not when - the order answerIndex used to walk, which the legend counts depend on.
describe("buildRecords folding answers", () => {
    const Q = "concept-q";

    it("lets a registration answer outrank an enrolment and a visit", async () => {
        const out = await records({
            subjects: [subject("a", "1", {answers: {[Q]: "from registration"}})],
            visits: [visit("a", MHM, {answers: {[Q]: "from enrolment"}, rank: RANK.enrolment}),
                     visit("a", WATER, {answers: {[Q]: "from visit"}})],
        });
        assert.equal(out[0].answers[Q], "from registration");
    });

    it("lets an enrolment outrank a visit", async () => {
        const out = await records({
            subjects: [subject("a", "1")],
            visits: [visit("a", WATER, {answers: {[Q]: "from visit"}}),
                     visit("a", MHM, {answers: {[Q]: "from enrolment"}, rank: RANK.enrolment})],
        });
        assert.equal(out[0].answers[Q], "from enrolment");
    });

    it("takes the newest visit's answer among visits", async () => {
        const out = await records({
            subjects: [subject("a", "1")],
            visits: [visit("a", WATER, {date: "2026-01-01", answers: {[Q]: "older"}}),
                     visit("a", WATER, {date: "2026-09-01", answers: {[Q]: "newer"}})],
        });
        assert.equal(out[0].answers[Q], "newer");
    });

    it("keeps the first enrolment's answer when two enrolments carry one", async () => {
        const out = await records({
            subjects: [subject("a", "1")],
            visits: [visit("a", MHM, {answers: {[Q]: "first"}, rank: RANK.enrolment}),
                     visit("a", MHM, {answers: {[Q]: "second"}, rank: RANK.enrolment})],
        });
        assert.equal(out[0].answers[Q], "first");
    });

    it("lets an unanswered registration question shadow a later visit, as it always did", async () => {
        const out = await records({
            subjects: [subject("a", "1", {answers: {[Q]: null}})],
            visits: [visit("a", WATER, {answers: {[Q]: "from visit"}})],
        });
        assert.notProperty(out[0].answers, Q);
    });

    it("drops answers with no value", async () => {
        const out = await records({
            subjects: [subject("a", "1", {answers: {empty: "", none: null, list: [], real: "yes"}})],
            visits: [],
        });
        assert.deepEqual(out[0].answers, {real: "yes"});
    });

    it("gathers answers off a visit of a form no filter asks about", async () => {
        const out = await records({
            subjects: [subject("a", "1")],
            visits: [visit("a", "enc:Household:Monitoring Form", {answers: {[Q]: "from a form nobody filters on"}})],
        });
        assert.equal(out[0].answers[Q], "from a form nobody filters on");
        assert.deepEqual(out[0].forms, {}, "but its form entry is still left out");
    });
});

// What a follow-up rule reads: every filled visit's answer, and the visits AVNI has scheduled.
describe("buildRecords keeping a follow-up form's history", () => {
    const FOLLOW_UP = "penc:Family Member:Menstrual hygiene:Menstrual hygiene Follow-up";
    const definitions = {forms: [{id: FOLLOW_UP, kind: "penc", subject_type: "Family Member",
        program: "Menstrual hygiene", encounter_type: "Menstrual hygiene Follow-up", rollup: "member"}],
        followUps: [{id: "followup:1", form_id: FOLLOW_UP, concept_uuid: "c-used",
            starts_with_form_id: MHM, starts_with_date_concept_uuid: CUP}]};
    const followUp = (date, answer, extra = {}) => ({subject: "m1", id: FOLLOW_UP, rank: RANK.visit,
        date: date ? time(date) : null, cancelDate: null, answers: {}, dates: {},
        history: answer ? {"c-used": answer} : {}, earliest: null, max: null, ...extra});
    const build = visits => buildRecords({subjects: [subject("h1", "12")], visits,
        memberLinks: [{group: "h1", member: "m1"}], definitions, yieldFn: async () => {}});

    it("keeps each filled visit's answer with its date", async () => {
        const [record] = await build([followUp("2026-10-01", "No"), followUp("2026-11-01", "Yes")]);
        assert.deepEqual(record.members[0].forms[FOLLOW_UP].history, [
            {date: time("2026-10-01"), answers: {"c-used": "No"}},
            {date: time("2026-11-01"), answers: {"c-used": "Yes"}},
        ]);
    });

    it("keeps a visit that is scheduled and not yet made, apart from the filled ones", async () => {
        const scheduled = followUp(null, null, {earliest: time("2026-12-01"), max: time("2026-12-08")});
        const [record] = await build([followUp("2026-11-01", "Yes"), scheduled]);
        const entry = record.members[0].forms[FOLLOW_UP];
        assert.deepEqual(entry.scheduled, [{earliest: time("2026-12-01"), max: time("2026-12-08")}]);
        assert.equal(entry.history.length, 1);
    });

    it("drops a cancelled visit from both", async () => {
        const cancelled = followUp(null, null, {cancelDate: time("2026-12-02"), earliest: time("2026-12-01")});
        const [record] = await build([cancelled]);
        const entry = record.members[0].forms[FOLLOW_UP];
        assert.isUndefined(entry.scheduled);
        assert.isUndefined(entry.history);
    });

    it("reads the date that says who is followed up, even when no date filter asks for it", () => {
        assert.deepEqual([...dateConceptsByForm(definitions)[MHM]], [CUP]);
    });
});

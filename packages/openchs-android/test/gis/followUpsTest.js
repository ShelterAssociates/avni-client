import {assert} from "chai";
import {FOLLOW_UP, applyFollowUpFilter, followUpLabel, followUpProgress} from "../../src/gis/followUps";

const FOLLOW_UP_FORM = "penc:Family Member:Menstrual hygiene:Menstrual hygiene Follow-up";
const ENROLMENT = "enrol:Family Member:Menstrual hygiene";
const USED = "c-used", CUP_DATE = "c-cup-date";

// The cup rule as the MHM team works to it: two follow-ups running that say the cup was used and no
// more are needed; three that say it was not and the cup is taken back.
const RULE = {
    id: "followup:1", label: "Cup follow-up", form_id: FOLLOW_UP_FORM, rollup: "member",
    concept_uuid: USED, positive: ["Yes"], done_after: 2, stop_after: 3,
    stop_label: "Take cup back", done_label: "Done - using cup",
    starts_with_form_id: ENROLMENT, starts_with_date_concept_uuid: CUP_DATE,
};

const time = text => new Date(text).getTime();
const NOW = time("2026-12-17");

// Visits in the order given, a month apart, each answering the question.
const history = answers => answers.map((answer, index) => ({
    date: time("2026-01-10") + index * 30 * 86400000,
    answers: {[USED]: answer},
}));

const progress = answers => followUpProgress(history(answers), RULE);

describe("followUpProgress - the cup rule", () => {
    it("is finished by two uses in a row", () => {
        assert.equal(progress(["Yes", "Yes"]).state, "done");
    });

    it("needs a third visit when the cup is first used in the second", () => {
        assert.deepInclude(progress(["No", "Yes"]), {state: "open", round: 3});
        assert.equal(progress(["No", "Yes", "Yes"]).state, "done");
    });

    it("needs a fourth visit when the cup is first used in the third", () => {
        assert.deepInclude(progress(["No", "No", "Yes"]), {state: "open", round: 4});
        assert.equal(progress(["No", "No", "Yes", "Yes"]).state, "done");
    });

    it("takes the cup back after three visits that say it was not used", () => {
        assert.equal(progress(["No", "No", "No"]).state, "stop");
    });

    it("counts refusals in total, so a member cannot be followed up for ever", () => {
        assert.deepInclude(progress(["No", "Yes", "No"]), {state: "open", round: 4});
        assert.equal(progress(["No", "Yes", "No", "No"]).state, "stop");
    });

    it("starts the run of uses again after a refusal", () => {
        assert.deepInclude(progress(["Yes", "No"]), {state: "open", round: 3});
        assert.deepInclude(progress(["Yes", "No", "Yes"]), {state: "open", round: 4});
    });

    it("stays finished once it is: a later visit does not reopen it", () => {
        assert.equal(progress(["Yes", "Yes", "No", "No", "No"]).state, "done");
    });

    it("expects the first visit when none has been made", () => {
        assert.deepInclude(progress([]), {state: "open", round: 1});
    });

    it("reads the visits by date, whatever order they arrive in", () => {
        const visits = history(["No", "No", "No"]);
        visits[2].answers[USED] = "Yes";
        assert.equal(followUpProgress([visits[2], visits[0], visits[1]], RULE).state, "open");
    });

    it("skips a visit that did not answer the question", () => {
        const visits = history(["Yes", "Yes"]);
        visits[1].answers = {};
        assert.deepInclude(followUpProgress(visits, RULE), {state: "open", round: 2});
    });

    it("matches a multi-select answer that includes a good answer", () => {
        assert.equal(followUpProgress(history([["Yes"], ["Yes"]]), RULE).state, "done");
    });
});

describe("followUpLabel - what the worker should do", () => {
    const entry = (answers, scheduled) => ({filled: answers.length > 0, history: history(answers), scheduled});

    it("says the cup must be taken back", () => {
        assert.equal(followUpLabel(entry(["No", "No", "No"]), RULE, NOW), "Take cup back");
    });

    it("says the member is done", () => {
        assert.equal(followUpLabel(entry(["Yes", "Yes"]), RULE, NOW), "Done - using cup");
    });

    it("is overdue once the scheduled visit's last date has passed", () => {
        const scheduled = [{earliest: time("2026-11-01"), max: time("2026-11-08")}];
        assert.equal(followUpLabel(entry(["No"], scheduled), RULE, NOW), FOLLOW_UP.overdue);
    });

    it("is due while today is inside the scheduled window", () => {
        const scheduled = [{earliest: time("2026-12-14"), max: time("2026-12-21")}];
        assert.equal(followUpLabel(entry(["No"], scheduled), RULE, NOW), FOLLOW_UP.due);
    });

    it("waits for the next cycle when the scheduled visit is still ahead", () => {
        const scheduled = [{earliest: time("2027-01-05"), max: time("2027-01-12")}];
        assert.equal(followUpLabel(entry(["Yes"], scheduled), RULE, NOW), FOLLOW_UP.upcoming);
    });

    it("takes the earliest of several scheduled visits", () => {
        const scheduled = [{earliest: time("2027-01-05"), max: time("2027-01-12")},
            {earliest: time("2026-11-01"), max: time("2026-11-08")}];
        assert.equal(followUpLabel(entry(["No"], scheduled), RULE, NOW), FOLLOW_UP.overdue);
    });

    it("still asks for the visit when AVNI has none scheduled", () => {
        assert.equal(followUpLabel(entry(["No"], []), RULE, NOW), FOLLOW_UP.needed);
        assert.equal(followUpLabel(entry(["No"]), RULE, NOW), FOLLOW_UP.needed);
    });

    it("ignores a scheduled visit once the member is done, as AVNI keeps scheduling them", () => {
        const scheduled = [{earliest: time("2026-11-01"), max: time("2026-11-08")}];
        assert.equal(followUpLabel(entry(["Yes", "Yes"], scheduled), RULE, NOW), "Done - using cup");
    });
});

describe("applyFollowUpFilter - colouring houses by their members", () => {
    const member = (uuid, answers, {cupGiven = true, scheduled} = {}) => ({
        uuid,
        forms: {
            ...(cupGiven && {[ENROLMENT]: {filled: true, dates: {[CUP_DATE]: time("2026-01-01")}}}),
            ...(answers && {[FOLLOW_UP_FORM]: {filled: answers.length > 0, history: history(answers), scheduled}}),
        },
    });
    const house = (key, members) => ({key, uuid: "hh-" + key, forms: {}, members});
    const apply = records => applyFollowUpFilter({records, rule: RULE, now: NOW});

    it("colours a house by its most urgent member", () => {
        const {answerByKey} = apply([
            house("1", [member("a", ["Yes", "Yes"]), member("b", ["No", "No", "No"])]),
            house("2", [member("c", ["Yes", "Yes"])]),
            house("3", [member("d", ["No"])]),
        ]);
        assert.deepEqual(answerByKey, {"1": "Take cup back", "2": "Done - using cup", "3": FOLLOW_UP.needed});
    });

    it("leaves out a house where nobody was given a cup", () => {
        const {answerByKey} = apply([house("1", [member("a", null, {cupGiven: false})]), house("2", [])]);
        assert.deepEqual(answerByKey, {});
    });

    it("expects the first follow-up from a member who has the cup and no visit yet", () => {
        assert.deepEqual(apply([house("1", [member("a", null)])]).answerByKey, {"1": FOLLOW_UP.needed});
    });

    it("counts a member with follow-ups even when the cup date was never recorded", () => {
        const noDate = member("a", ["No"]);
        noDate.forms[ENROLMENT].dates = {};
        assert.deepEqual(apply([house("1", [noDate])]).answerByKey, {"1": FOLLOW_UP.needed});
    });

    it("says how many members share the house's label", () => {
        const {memberCounts} = apply([
            house("1", [member("a", ["No", "No", "No"]), member("b", ["No", "No", "No"]), member("c", ["Yes", "Yes"])]),
            house("2", [member("d", ["No", "No", "No"])]),
        ]);
        assert.equal(memberCounts["Take cup back"], 3);
    });

    it("gives the cup-back label the alarm colour and keeps the legend in order of urgency", () => {
        const {answerColors} = apply([house("1", [member("a", ["No", "No", "No"])])]);
        assert.deepEqual(Object.keys(answerColors),
            ["Take cup back", FOLLOW_UP.overdue, FOLLOW_UP.due, FOLLOW_UP.needed, FOLLOW_UP.upcoming, "Done - using cup"]);
        assert.equal(answerColors["Take cup back"], "#C0392B");
    });

    it("reads the house's own visits when the rule is not about members", () => {
        const rule = {...RULE, rollup: "household", starts_with_form_id: null, starts_with_date_concept_uuid: null};
        const records = [{key: "9", uuid: "hh-9", members: [],
            forms: {[FOLLOW_UP_FORM]: {filled: true, history: history(["Yes", "Yes"])}}}];
        assert.deepEqual(applyFollowUpFilter({records, rule, now: NOW}).answerByKey, {"9": "Done - using cup"});
    });

    it("takes the first household of a structure, as every other filter does", () => {
        const {answerByKey} = apply([
            house("1", [member("a", ["Yes", "Yes"])]),
            house("1", [member("b", ["No", "No", "No"])]),
        ]);
        assert.deepEqual(answerByKey, {"1": "Done - using cup"});
    });
});

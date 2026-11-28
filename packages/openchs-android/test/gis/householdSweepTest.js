import _ from "lodash";
import {assert} from "chai";
import {RANK, sweep, sweepPlan} from "../../src/gis/householdSweep";

const WATER = "enc:Household:Water";
const DAILY = "penc:Household:Sanitation program:Daily Reporting";
const MHM = "enrol:Family Member:Menstrual hygiene";

const definitions = {
    forms: [
        {id: WATER, kind: "enc", subject_type: "Household", encounter_type: "Water"},
        {id: DAILY, kind: "penc", subject_type: "Household", program: "Sanitation program",
         encounter_type: "Daily Reporting", anchor_concept_uuid: "c-agreement"},
        {id: MHM, kind: "enrol", subject_type: "Family Member", program: "Menstrual hygiene", rollup: "member"},
    ],
    stages: [{form_id: DAILY, concept_uuid: "c-cement"}],
};

describe("sweepPlan", () => {
    const plan = sweepPlan({definitions, concepts: [{uuid: "c1"}, {uuid: "c2"}],
        occupancyConceptUuid: "c-occupancy", dateConcepts: {[DAILY]: new Set(["c-agreement", "c-cement"])}});

    it("asks for one query per kind, limited to the configured types", () => {
        assert.deepEqual(plan.encounterTypes, ["Water"]);
        assert.deepEqual(plan.programEncounterTypes, ["Daily Reporting"]);
        assert.deepEqual(plan.programs, ["Menstrual hygiene"]);
        assert.deepEqual(plan.subjectTypes.sort(), ["Family Member", "Household"]);
    });

    it("reads only the concepts some filter needs, plus the occupancy question", () => {
        assert.deepEqual([...plan.conceptUuids].sort(), ["c-occupancy", "c1", "c2"]);
    });

    it("notices when a form rolls up from members", () => {
        assert.isTrue(plan.needsMembers);
        assert.isFalse(sweepPlan({definitions: {forms: [definitions.forms[0]]}}).needsMembers);
    });

    it("knows every form it must record", () => {
        assert.deepEqual([...plan.formIds].sort(), [WATER, DAILY, MHM].sort());
    });

    it("asks for nothing when there is nothing configured", () => {
        const empty = sweepPlan();
        assert.equal(empty.conceptUuids.size, 0);
        assert.deepEqual(empty.encounterTypes, []);
        assert.isFalse(empty.needsMembers);
    });

    it("ranks where an answer came from, registration first", () => {
        assert.isBelow(RANK.registration, RANK.enrolment);
        assert.isBelow(RANK.enrolment, RANK.visit);
    });
});

// The cost of the sweep is dominated by how many rows have to have their observations read.
describe("sweepPlan narrowing what visits are scanned for", () => {
    it("leaves a registration-only question out of the visit scan", () => {
        const plan = sweepPlan({definitions, concepts: [{uuid: "c-on-registration"}],
            registrationConcepts: [{uuid: "c-on-registration"}]});
        assert.deepEqual([...plan.conceptUuids], ["c-on-registration"]);
        assert.deepEqual([...plan.visitConceptUuids], [], "no visit need be opened for it");
    });

    it("still scans visits for a question that can be answered in one", () => {
        const plan = sweepPlan({definitions, concepts: [{uuid: "c-in-visits"}],
            registrationConcepts: [{uuid: "c-on-registration"}]});
        assert.deepEqual([...plan.visitConceptUuids], ["c-in-visits"]);
    });

    it("keeps the occupancy question off the visit scan: it is a registration answer", () => {
        const plan = sweepPlan({definitions, concepts: [], occupancyConceptUuid: "c-occupancy"});
        assert.deepEqual([...plan.conceptUuids], ["c-occupancy"]);
        assert.deepEqual([...plan.visitConceptUuids], []);
    });

    it("scans visits for everything when the registration concepts are unknown", () => {
        const plan = sweepPlan({definitions, concepts: [{uuid: "c1"}, {uuid: "c2"}]});
        assert.deepEqual([...plan.visitConceptUuids].sort(), ["c1", "c2"]);
    });
});

// A sweep that does not hand the thread back blocks every touch, including the button that
// closes the screen: the spinner keeps turning because it is native, so it looks alive but is not.
describe("sweep yielding and cancellation", () => {
    const subject = uuid => ({uuid, firstName: uuid, subjectType: {name: "Household"},
        registrationDate: "2024-01-01", observations: []});
    const emptyResults = {length: 0};
    const services = {encounter: {filtered: () => emptyResults}, programEnrolment: {filtered: () => emptyResults},
        programEncounter: {filtered: () => emptyResults}, groupSubject: {filtered: () => emptyResults}};
    const plan = sweepPlan({definitions: {forms: [{id: "enc:Household:Water", kind: "enc",
        subject_type: "Household", encounter_type: "Water"}]}});

    it("hands the thread back between chunks", async () => {
        let yields = 0;
        const subjects = _.times(10, i => subject("s" + i));
        const out = await sweep({services, slumUuid: "slum", subjectTypeName: "Household", subjects, plan,
            chunk: 3, yieldFn: async () => { yields++; }});
        assert.equal(out.subjects.length, 10);
        assert.equal(yields, Math.ceil(10 / 3) - 1);
    });

    it("stops when the screen has gone, instead of reading the rest of the slum", async () => {
        const subjects = _.times(10, i => subject("s" + i));
        let seen = 0;
        try {
            await sweep({services, slumUuid: "slum", subjectTypeName: "Household", subjects, plan,
                chunk: 2, yieldFn: async () => { seen++; }, isCancelled: () => seen >= 2});
            assert.fail("should have thrown");
        } catch (e) {
            assert.isTrue(e.cancelled, "the error marks itself cancelled so the caller stays quiet");
        }
        assert.isBelow(seen, 5, "it gave up early rather than finishing the walk");
    });

    it("reads everything when nothing cancels it", async () => {
        const subjects = _.times(4, i => subject("s" + i));
        const out = await sweep({services, slumUuid: "slum", subjectTypeName: "Household", subjects, plan,
            chunk: 2, yieldFn: async () => {}, isCancelled: () => false});
        assert.equal(out.subjects.length, 4);
        assert.deepEqual(out.visits, []);
        assert.deepEqual(out.memberLinks, []);
    });
});

// Pressing sync while a sweep runs is what crashed the app: a live Realm collection is reshaped by
// the writer, and the next read segfaults inside librealm on the JS thread.
describe("sweep surviving a write underneath it", () => {
    const subject = uuid => ({uuid, firstName: uuid, subjectType: {name: "Household"},
        registrationDate: "2024-01-01", observations: [], isValid: () => true});
    const emptyResults = {length: 0};
    const services = {encounter: {filtered: () => emptyResults}, programEnrolment: {filtered: () => emptyResults},
        programEncounter: {filtered: () => emptyResults}, groupSubject: {filtered: () => emptyResults}};
    const plan = sweepPlan({definitions: {forms: []}});

    function liveCollection(rows) {
        const collection = rows.slice();
        collection.snapshot = () => {
            const frozen = rows.slice();
            frozen.snapshotTaken = true;
            return frozen;
        };
        return collection;
    }

    it("takes a static snapshot instead of reading the live collection", async () => {
        const live = liveCollection(_.times(5, i => subject("s" + i)));
        let snapshotted = false;
        live.snapshot = () => { snapshotted = true; return _.times(5, i => subject("s" + i)); };
        await sweep({services, slumUuid: "slum", subjectTypeName: "Household", subjects: live, plan,
            chunk: 2, yieldFn: async () => {}});
        assert.isTrue(snapshotted, "the live collection must not be indexed directly");
    });

    it("is unaffected when the live collection is emptied mid-sweep", async () => {
        const rows = _.times(6, i => subject("s" + i));
        const live = liveCollection(rows);
        let yields = 0;
        const out = await sweep({services, slumUuid: "slum", subjectTypeName: "Household", subjects: live, plan,
            chunk: 2, yieldFn: async () => { yields++; live.length = 0; rows.length = 0; }});
        assert.equal(out.subjects.length, 6, "the snapshot kept all six rows");
        assert.isAbove(yields, 0);
    });

    it("skips a row a write has deleted", async () => {
        const rows = [subject("alive"), {...subject("deleted"), isValid: () => false}, subject("alive2")];
        const out = await sweep({services, slumUuid: "slum", subjectTypeName: "Household", subjects: rows, plan,
            chunk: 10, yieldFn: async () => {}});
        assert.deepEqual(_.map(out.subjects, "uuid"), ["alive", "alive2"]);
    });

    it("still works for a plain array with no snapshot method", async () => {
        const out = await sweep({services, slumUuid: "slum", subjectTypeName: "Household",
            subjects: [subject("a"), subject("b")], plan, chunk: 1, yieldFn: async () => {}});
        assert.equal(out.subjects.length, 2);
    });
});

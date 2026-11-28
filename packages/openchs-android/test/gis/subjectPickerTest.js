import _ from "lodash";
import {assert} from "chai";
import {
    SELECTABLE, SELECTED, allowedFilter, buildSelectionIndex, candidatesOffMap, initialSlumUuid, pickerTarget,
    selectionColouring, selectionCounts, tapOutcome, toggleDiff, toggleSelection, trayItems,
} from "../../src/gis/subjectPicker";

const HOUSEHOLD = {name: "Household", group: true, household: true};
const MEMBER = {name: "Family Member", group: false, household: false};
const REGISTER = {name: "Material Delivery Register", group: false, household: false};

const households = [
    {uuid: "h12", number: "0012", name: "Pawar"},
    {uuid: "h13", number: "0013", name: "Shaikh"},
    {uuid: "h14a", number: "0014", name: "Jadhav"},
    {uuid: "h14b", number: "0014", name: "More"},
];
const members = [
    {uuid: "m1", name: "Sunita Pawar", householdUuid: "h12"},
    {uuid: "m2", name: "Ravi Pawar", householdUuid: "h12"},
    {uuid: "m3", name: "Ayesha Shaikh", householdUuid: "h13"},
    {uuid: "m9", name: "Lost", householdUuid: "elsewhere"},
];

describe("pickerTarget", () => {
    it("picks houses directly for the subject type the map draws", () => {
        assert.deepEqual(pickerTarget({subjectType: HOUSEHOLD, chosenMapTypeNames: ["Household"]}),
            {kind: "household", mapSubjectTypeName: "Household"});
    });

    it("picks people through their household's house", () => {
        assert.deepEqual(pickerTarget({subjectType: MEMBER, chosenMapTypeNames: ["Household"], groupTypesOfMember: [HOUSEHOLD]}),
            {kind: "member", mapSubjectTypeName: "Household"});
    });

    it("draws every household type when the GIS server chose no map forms", () => {
        assert.equal(pickerTarget({subjectType: HOUSEHOLD, chosenMapTypeNames: []}).kind, "household");
        assert.equal(pickerTarget({subjectType: MEMBER, chosenMapTypeNames: null, groupTypesOfMember: [HOUSEHOLD]}).kind, "member");
    });

    it("offers no map for a subject type that lives on no house", () => {
        assert.isNull(pickerTarget({subjectType: REGISTER, chosenMapTypeNames: ["Household"]}));
        assert.isNull(pickerTarget({subjectType: REGISTER, chosenMapTypeNames: []}));
        assert.isNull(pickerTarget({subjectType: null, chosenMapTypeNames: []}));
    });
});

describe("allowedFilter", () => {
    it("allows everyone when the rule names nobody", () => {
        assert.isTrue(allowedFilter([], [])("anyone"));
        assert.isTrue(allowedFilter(undefined, undefined)("anyone"));
    });

    it("allows only the rule's list, minus the exclusions", () => {
        const allowed = allowedFilter(["h12", "h13"], ["h13"]);
        assert.isTrue(allowed("h12"));
        assert.isFalse(allowed("h13"));
        assert.isFalse(allowed("h14a"));
    });

    it("allows nobody when the rule passes its match-nothing placeholder", () => {
        const allowed = allowedFilter(["00000000-0000-0000-0000-000000000000"], []);
        assert.isFalse(_.some(households, h => allowed(h.uuid)));
    });
});

describe("buildSelectionIndex", () => {
    it("puts each allowed household on its house, keyed like the map", () => {
        const index = buildSelectionIndex({kind: "household", households, isAllowed: allowedFilter(["h12", "h14a", "h14b"])});
        assert.sameMembers(_.keys(index.byKey), ["12", "14"]);
        assert.equal(index.byKey["12"][0].label, "#0012 · Pawar");
        assert.lengthOf(index.byKey["14"], 2);
    });

    it("puts each allowed member on their household's house", () => {
        const index = buildSelectionIndex({kind: "member", households, members, isAllowed: uuid => uuid !== "m2"});
        assert.deepEqual(_.map(index.byKey["12"], "uuid"), ["m1"]);
        assert.equal(index.byUuid.m3.number, "0013");
        assert.notProperty(index.byUuid, "m9", "a member whose household is not in this slum");
    });
});

describe("tapOutcome", () => {
    const index = buildSelectionIndex({kind: "household", households});

    it("does nothing on a house with no one eligible", () => {
        assert.deepEqual(tapOutcome(index, "0099"), {type: "none"});
    });

    it("toggles the one household on a house straight away", () => {
        assert.deepEqual(tapOutcome(index, "12"), {type: "toggle", uuid: "h12"});
    });

    it("asks which household when several are registered on the house", () => {
        const outcome = tapOutcome(index, "0014");
        assert.equal(outcome.type, "choose");
        assert.sameMembers(_.map(outcome.candidates, "uuid"), ["h14a", "h14b"]);
    });

    it("always asks which people for a member question, even one", () => {
        const memberIndex = buildSelectionIndex({kind: "member", households, members});
        assert.equal(tapOutcome(memberIndex, "13").type, "choose");
    });
});

describe("toggleSelection", () => {
    it("adds and removes in multi-select", () => {
        assert.deepEqual(toggleSelection(["a"], "b", true), ["a", "b"]);
        assert.deepEqual(toggleSelection(["a", "b"], "a", true), ["b"]);
    });

    it("replaces in single-select, and unticks on a second tap", () => {
        assert.deepEqual(toggleSelection(["a"], "b", false), ["b"]);
        assert.deepEqual(toggleSelection(["b"], "b", false), []);
        assert.deepEqual(toggleSelection([], "b", false), ["b"]);
    });
});

describe("selectionColouring", () => {
    it("colours a house selected when any of its candidates is picked", () => {
        const index = buildSelectionIndex({kind: "member", households, members});
        const {answerByKey, answerColors} = selectionColouring(index, ["m2"]);
        assert.deepEqual(answerByKey, {"12": SELECTED, "13": SELECTABLE});
        assert.notEqual(answerColors[SELECTED], answerColors[SELECTABLE]);
    });

    it("counts only the houses on the map", () => {
        const counts = selectionCounts({"12": SELECTED, "13": SELECTABLE, "77": SELECTABLE}, ["12", "13", "14"]);
        assert.deepEqual(counts, {[SELECTED]: 1, [SELECTABLE]: 1});
    });
});

describe("trayItems", () => {
    const index = buildSelectionIndex({kind: "household", households});

    it("lists picks in the order they were made", () => {
        assert.deepEqual(_.map(trayItems(index, ["h13", "h12"]), "uuid"), ["h13", "h12"]);
    });

    it("keeps a pick this slum cannot show, described by the caller", () => {
        const items = trayItems(index, ["other"], uuid => ({uuid, label: "#0400 · Kale", number: "0400"}));
        assert.equal(items[0].label, "#0400 · Kale");
        assert.equal(trayItems(index, ["gone"])[0].uuid, "gone");
    });
});

describe("candidatesOffMap", () => {
    it("lists eligible picks whose house has no footprint", () => {
        const index = buildSelectionIndex({kind: "household", households});
        assert.sameMembers(_.map(candidatesOffMap(index, ["12", "13"]), "uuid"), ["h14a", "h14b"]);
        assert.deepEqual(candidatesOffMap(index, ["12", "13", "14"]), []);
    });
});

describe("toggleDiff", () => {
    it("toggles only what changed, so a house kept is not unticked", () => {
        assert.sameMembers(toggleDiff(["a", "b"], ["b", "c"]), ["a", "c"]);
    });

    it("is nothing when the worker changed nothing", () => {
        assert.deepEqual(toggleDiff(["a", "b"], ["b", "a"]), []);
    });

    it("reads a single-select answer, which is one uuid, not a list", () => {
        assert.deepEqual(toggleDiff("a", ["b"]), ["a", "b"]);
        assert.deepEqual(toggleDiff(null, ["b"]), ["b"]);
        assert.deepEqual(toggleDiff("a", []), ["a"]);
    });
});

describe("initialSlumUuid", () => {
    const slums = [{uuid: "s1", name: "Alase"}, {uuid: "s2", name: "Ganesh Nagar"}];

    it("opens on the slum most pickable subjects live in", () => {
        assert.equal(initialSlumUuid(slums, ["s2", "s2", "s1"]), "s2");
    });

    it("ignores locations that are not a synced slum", () => {
        assert.equal(initialSlumUuid(slums, ["ward-9", "ward-9", "s1"]), "s1");
    });

    it("falls back to the first synced slum", () => {
        assert.equal(initialSlumUuid(slums, []), "s1");
        assert.isNull(initialSlumUuid([], ["s1"]));
    });
});

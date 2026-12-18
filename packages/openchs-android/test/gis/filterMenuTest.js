import {assert} from "chai";
import {arrangeFilters, dropdownItems, hasHeadings, menuKey} from "../../src/gis/filterMenu";

const WATER = "enc:Household:Water";
const DAILY = "penc:Household:Sanitation program:Daily Reporting";

// One filter of every kind, in the order the app lists them without a menu.
const FILTERS = [
    {key: "__duplicates__", label: "Duplicates", kind: "duplicates", count: 2},
    {key: `completion:${WATER}`, label: "Water", kind: "completion", definition: {id: WATER}, count: 9},
    {key: `completion:${DAILY}`, label: "Toilet (old form)", kind: "completion", definition: {id: DAILY}, count: 9},
    {key: `stage:${DAILY}`, label: "Toilet (old form) stage", kind: "stage", definition: {id: DAILY}, count: 4},
    {key: "impactPair:pair:7", label: "OHOT impact pre/post", kind: "impactPair", pair: {id: "pair:7"}, count: 3},
    {key: "followUp:followup:2", label: "Cup follow-up", kind: "followUp", rule: {id: "followup:2"}, count: 5},
    {key: "completeness", label: "Required forms", kind: "completeness", count: 9},
    {key: "anomaly", label: "Filled but not occupied", kind: "anomaly", count: 1},
    {key: `filledBy:${WATER}`, label: "Water filled by", kind: "filledBy", definition: {id: WATER}, count: 9},
    {key: "rule:4", label: "Stuck toilets", kind: "rule", ruleFilter: {id: "rule:4"}, count: 6},
    {key: "c-toilet", label: "Do you have a toilet at home?", kind: "concept", concept: {uuid: "c-toilet"}, count: 8},
];

const line = (key, extra = {}) => ({key, label: "", heading: "", show: true, ...extra});
const labels = filters => filters.map(filter => filter.label);

describe("menuKey", () => {
    it("names every kind of filter the way the server's menu does", () => {
        assert.deepEqual(FILTERS.map(menuKey), [
            "duplicates", `form:${WATER}`, `form:${DAILY}`, `stage:${DAILY}`, "pair:7", "followup:2",
            "required", "anomaly", `filledby:${WATER}`, "rule:4", "concept:c-toilet",
        ]);
    });
});

describe("arrangeFilters", () => {
    it("leaves the list alone when the server sends no menu", () => {
        assert.strictEqual(arrangeFilters(FILTERS, null), FILTERS);
        assert.strictEqual(arrangeFilters(FILTERS, []), FILTERS);
    });

    it("puts the filters in the menu's order", () => {
        const menu = [line("concept:c-toilet"), line("rule:4"), line("duplicates")];
        assert.deepEqual(labels(arrangeFilters(FILTERS, menu)).slice(0, 3),
            ["Do you have a toilet at home?", "Stuck toilets", "Duplicates"]);
    });

    it("keeps a filter the menu does not list, after the listed ones in the order it had", () => {
        const menu = [line("required"), line("duplicates")];
        assert.deepEqual(labels(arrangeFilters(FILTERS, menu)), ["Required forms", "Duplicates", "Water",
            "Toilet (old form)", "Toilet (old form) stage", "OHOT impact pre/post", "Cup follow-up",
            "Filled but not occupied", "Water filled by", "Stuck toilets", "Do you have a toilet at home?"]);
    });

    it("hides what the menu switches off", () => {
        const arranged = arrangeFilters(FILTERS, [line("duplicates", {show: false}), line("anomaly", {show: false})]);
        assert.notIncludeMembers(labels(arranged), ["Duplicates", "Filled but not occupied"]);
        assert.lengthOf(arranged, FILTERS.length - 2);
    });

    it("renames a filter, and keeps everything else about it", () => {
        const arranged = arrangeFilters(FILTERS, [line("required", {label: "Surveys still missing"})]);
        assert.include(arranged[0], {label: "Surveys still missing", key: "completeness", kind: "completeness", count: 9});
    });

    it("ignores a line for a filter this phone does not have", () => {
        const arranged = arrangeFilters(FILTERS, [line("rule:99"), line("form:enc:Household:Gone"), line("duplicates")]);
        assert.equal(arranged[0].label, "Duplicates");
        assert.lengthOf(arranged, FILTERS.length);
    });

    it("gathers the lines of a heading where the heading first appears", () => {
        const menu = [
            line(`stage:${DAILY}`, {heading: "Toilets"}),
            line("duplicates"),
            line("rule:4", {heading: "Toilets"}),
            line(`form:${WATER}`, {heading: "Surveys"}),
            line(`form:${DAILY}`, {heading: "Toilets"}),
        ];
        const arranged = arrangeFilters(FILTERS, menu).slice(0, 5);
        assert.deepEqual(arranged.map(filter => [filter.label, filter.heading || ""]), [
            ["Toilet (old form) stage", "Toilets"], ["Stuck toilets", "Toilets"], ["Toilet (old form)", "Toilets"],
            ["Duplicates", ""], ["Water", "Surveys"],
        ]);
    });
});

// What react-native-dropdown-picker 5.4.2 does to its items before drawing them: every child is
// spliced in straight after its parent, so children it is given in order come out reversed.
function asTheLibraryDrawsThem(items) {
    const sorted = items.filter(item => item.parent === undefined || item.parent === null);
    items.filter(item => item.parent !== undefined && item.parent !== null).forEach(child => {
        const index = sorted.findIndex(item => item.parent === child.parent || item.value === child.parent);
        if (index > -1) sorted.splice(index + 1, 0, child);
    });
    return sorted;
}

describe("dropdownItems", () => {
    const first = {label: "Survey status", value: "__status__"};

    it("lists the filters with their counts under the fixed first row", () => {
        const items = dropdownItems(FILTERS.slice(0, 2), first);
        // Marked selectable because the library treats every top-level row as a heading once headings are in use.
        assert.deepEqual(items, [{...first, selectable: true},
            {label: "Duplicates (2)", value: "__duplicates__", selectable: true},
            {label: "Water (9)", value: `completion:${WATER}`, selectable: true}]);
    });

    it("draws each heading once, with its filters under it in order", () => {
        const arranged = arrangeFilters(FILTERS, [
            line("duplicates"),
            line(`form:${DAILY}`, {heading: "Toilets"}), line(`stage:${DAILY}`, {heading: "Toilets"}),
            line("rule:4", {heading: "Toilets"}),
            line("required"),
        ]).slice(0, 5);
        const drawn = asTheLibraryDrawsThem(dropdownItems(arranged, first));
        assert.deepEqual(drawn.map(item => item.label), ["Survey status", "Duplicates (2)", "Toilets",
            "Toilet (old form) (9)", "Toilet (old form) stage (4)", "Stuck toilets (6)", "Required forms (9)"]);
        const heading = drawn[2];
        assert.include(heading, {selectable: false});
        assert.isTrue(drawn.filter(item => item !== heading).every(item => item.selectable === true));
        assert.deepEqual(drawn.slice(3, 6).map(item => item.parent), [heading.value, heading.value, heading.value]);
        assert.isUndefined(drawn[6].parent);
    });
});

describe("hasHeadings", () => {
    it("is true only when some filter sits under a heading", () => {
        assert.isFalse(hasHeadings(FILTERS));
        assert.isTrue(hasHeadings(arrangeFilters(FILTERS, [line("duplicates", {heading: "Checks"})])));
    });
});

describe("arrangeFilters - questions the phone found by name", () => {
    // chosenConcepts falls back to the question's name when the phone's concept uuid differs
    // from the one the server holds; the menu names the server's uuid.
    const phoneToilet = {key: "phone-uuid", label: "Do you have a toilet at home?", kind: "concept",
        concept: {uuid: "phone-uuid", name: "Do you have a toilet at home?"}, count: 8};
    const filters = [FILTERS[0], phoneToilet];
    const mapFilters = [{concept_uuid: "server-uuid", concept_name: "Do you have a toilet at home? "}];

    it("puts it where the menu puts the server's question", () => {
        const arranged = arrangeFilters(filters, [line("concept:server-uuid", {heading: "Toilet at home"}), line("duplicates")], mapFilters);
        assert.deepEqual(arranged.map(filter => [filter.label, filter.heading]),
            [["Do you have a toilet at home?", "Toilet at home"], ["Duplicates", ""]]);
    });

    it("hides it when the menu hides the server's question", () => {
        const arranged = arrangeFilters(filters, [line("concept:server-uuid", {show: false})], mapFilters);
        assert.deepEqual(arranged.map(filter => filter.label), ["Duplicates"]);
    });
});

describe("arrangeFilters - a menu it cannot read", () => {
    it("leaves the list in the app's own order instead of failing", () => {
        assert.deepEqual(arrangeFilters(FILTERS, [null, 7, {key: "duplicates", label: {}, heading: 3}]).map(f => f.key)[0], "__duplicates__");
        assert.lengthOf(arrangeFilters(FILTERS, [null, 7]), FILTERS.length);
    });
});

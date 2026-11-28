import {assert} from "chai";
import {OVERALL, defaultWindowId, inWindow, resolveWindow, windowChoices, windowFromRange} from "../../src/gis/dateWindow";

const PRESETS = [
    {id: "fy-2026", label: "FY 2026-27", from: "2026-04-01", to: "2027-03-31"},
    {id: "fy-2025", label: "FY 2025-26", from: "2025-04-01", to: "2026-03-31"},
];

const time = text => new Date(text).getTime();

describe("windowFromRange", () => {
    it("covers whole days at both ends", () => {
        const window = windowFromRange("2026-04-01", "2026-04-01");
        assert.isTrue(inWindow(time("2026-04-01T00:00:00"), window));
        assert.isTrue(inWindow(time("2026-04-01T23:59:00"), window));
        assert.isFalse(inWindow(time("2026-04-02T00:00:00"), window));
    });

    it("is open-ended when only one side is given", () => {
        assert.isTrue(inWindow(time("2030-01-01"), windowFromRange("2026-04-01", null)));
        assert.isFalse(inWindow(time("2020-01-01"), windowFromRange("2026-04-01", null)));
        assert.isTrue(inWindow(time("2020-01-01"), windowFromRange(null, "2026-04-01")));
    });

    it("is no window at all when neither side is given", () => {
        assert.isNull(windowFromRange(null, null));
    });
});

describe("resolveWindow", () => {
    it("resolves a financial year the server sent", () => {
        const window = resolveWindow("fy-2026", PRESETS);
        assert.isTrue(inWindow(time("2026-12-25"), window));
        assert.isFalse(inWindow(time("2026-03-31"), window));
        assert.isFalse(inWindow(time("2027-04-01"), window));
    });

    it("means no window for overall or nothing chosen", () => {
        assert.isNull(resolveWindow(OVERALL, PRESETS));
        assert.isNull(resolveWindow(null, PRESETS));
        assert.isNull(resolveWindow(undefined, PRESETS));
    });

    it("takes a range the worker typed", () => {
        const window = resolveWindow({from: "2026-01-01", to: "2026-01-31"}, PRESETS);
        assert.isTrue(inWindow(time("2026-01-15"), window));
        assert.isFalse(inWindow(time("2026-02-01"), window));
    });

    it("falls back to no window for an id the server no longer sends", () => {
        assert.isNull(resolveWindow("fy-1999", PRESETS));
    });
});

describe("defaultWindowId", () => {
    it("opens a project filter on the newest financial year", () => {
        assert.equal(defaultWindowId("current_fy", PRESETS), "fy-2026");
    });

    it("opens a survey-completion filter on everything ever", () => {
        assert.equal(defaultWindowId("overall", PRESETS), OVERALL);
        assert.equal(defaultWindowId(undefined, PRESETS), OVERALL);
    });

    it("falls back to overall when the server sent no financial years", () => {
        assert.equal(defaultWindowId("current_fy", []), OVERALL);
    });
});

describe("inWindow", () => {
    it("lets everything through when there is no window", () => {
        assert.isTrue(inWindow(null, null));
        assert.isTrue(inWindow(time("2026-01-01"), null));
    });

    it("excludes a record with no date once a window is active", () => {
        assert.isFalse(inWindow(null, resolveWindow("fy-2026", PRESETS)));
    });
});

describe("windowChoices", () => {
    it("offers overall first, then the server's financial years", () => {
        assert.deepEqual(windowChoices(PRESETS), [
            {id: OVERALL, label: "Overall"},
            {id: "fy-2026", label: "FY 2026-27"},
            {id: "fy-2025", label: "FY 2025-26"},
        ]);
    });
});

import _ from "lodash";
import {assert} from "chai";
import {
    ANSWER_PALETTE, DUPLICATE_STRIPES, STATUS_COLORS, assignAnswerColors, orderAnswerLabels, statusLegend, answerLegend, duplicateLabel,
    legendCountText,
} from "../../src/gis/colorCoding";

describe("assignAnswerColors", () => {
    it("gives each answer the next palette colour in the order given", () => {
        const colors = assignAnswerColors(["Owner", "Tenant", "Encroacher"]);
        assert.deepEqual(colors, {Owner: ANSWER_PALETTE[0], Tenant: ANSWER_PALETTE[1], Encroacher: ANSWER_PALETTE[2]});
    });

    it("wraps round the palette when there are more answers than colours", () => {
        const labels = _.range(ANSWER_PALETTE.length + 3).map(i => `answer ${i}`);
        const colors = assignAnswerColors(labels);
        assert.equal(_.size(colors), labels.length);
        assert.equal(colors["answer 0"], ANSWER_PALETTE[0]);
        assert.equal(colors[`answer ${ANSWER_PALETTE.length}`], ANSWER_PALETTE[0]);
        assert.equal(colors[`answer ${ANSWER_PALETTE.length + 2}`], ANSWER_PALETTE[2]);
    });

    it("ignores duplicates and nulls without consuming colours", () => {
        const colors = assignAnswerColors(["Yes", null, "Yes", "No"]);
        assert.deepEqual(colors, {Yes: ANSWER_PALETTE[0], No: ANSWER_PALETTE[1]});
    });

    it("is empty for no answers", () => {
        assert.deepEqual(assignAnswerColors([]), {});
    });

    it("has at least 15 distinct colours", () => {
        assert.isAtLeast(ANSWER_PALETTE.length, 15);
        assert.equal(_.uniq(ANSWER_PALETTE.map(c => c.toLowerCase())).length, ANSWER_PALETTE.length);
    });

    it("uses the website's colour for an answer the GIS metadata covers and the palette for the rest", () => {
        const colors = assignAnswerColors(["Own toilet", "Shared toilet", "Open"], {"Own toilet": "#00AA00"});
        assert.equal(colors["Own toilet"], "#00AA00");
        assert.equal(colors["Shared toilet"], ANSWER_PALETTE[0]);
        assert.equal(colors["Open"], ANSWER_PALETTE[1]);
    });

    it("never gives two answers of one question the same colour while the palette lasts", () => {
        const colors = assignAnswerColors(["A", "B", "C"], {A: ANSWER_PALETTE[0], C: ANSWER_PALETTE[0]});
        assert.equal(colors.A, ANSWER_PALETTE[0]);
        assert.equal(colors.B, ANSWER_PALETTE[1]);
        assert.equal(colors.C, ANSWER_PALETTE[2]);  // its preset clashes with A, so it takes the next free colour
        assert.equal(_.uniq(_.values(colors)).length, 3);
    });
});

describe("orderAnswerLabels", () => {
    it("puts the concept's own answers first, in concept order, then the rest as discovered", () => {
        const ordered = orderAnswerLabels(["Shared", "No + Shared", "Yes", "Yes + Shared"], ["Yes", "No", "Shared"]);
        assert.deepEqual(ordered, ["Yes", "Shared", "No + Shared", "Yes + Shared"]);
    });

    it("drops concept answers nobody gave", () => {
        assert.deepEqual(orderAnswerLabels(["No"], ["Yes", "No"]), ["No"]);
    });

    it("works without concept answers (text / numeric / duplicate filters)", () => {
        assert.deepEqual(orderAnswerLabels(["3", "2", "3"]), ["3", "2"]);
    });
});

describe("legends", () => {
    it("status legend uses the status colours and includes the duplicate status", () => {
        const legend = statusLegend();
        assert.deepEqual(legend.map(row => row.key), ["notSurveyed", "registered", "duplicate", "selected", "searchHit"]);
        legend.forEach(row => assert.equal(row.color, STATUS_COLORS[row.key].fill));
    });

    it("draws the duplicate row with the same stripes as the map", () => {
        const duplicate = _.find(statusLegend(), {key: "duplicate"});
        assert.deepEqual(duplicate.stripes, DUPLICATE_STRIPES);
        assert.notProperty(_.find(statusLegend(), {key: "registered"}), "stripes");
    });

    it("answer legend is derived from the colour map plus the no-data row", () => {
        const colors = assignAnswerColors(["Yes", "No"]);
        const legend = answerLegend(colors);
        assert.deepEqual(legend.map(row => [row.label, row.color]), [
            ["Yes", ANSWER_PALETTE[0]], ["No", ANSWER_PALETTE[1]], [STATUS_COLORS.noData.label, STATUS_COLORS.noData.fill],
        ]);
    });

    it("puts a count on every category it was given one for", () => {
        const colors = assignAnswerColors(["Yes", "No"]);
        const legend = answerLegend(colors, {Yes: 34, No: 12, noData: 5, filteredOut: 9});
        assert.deepEqual(legend.map(row => [row.label, row.count]), [
            ["Yes", 34], ["No", 12], [STATUS_COLORS.noData.label, 5], [STATUS_COLORS.filteredOut.label, 9],
        ]);
    });

    it("leaves out a category nothing is drawn in", () => {
        const colors = assignAnswerColors(["Yes", "No"]);
        const legend = answerLegend(colors, {Yes: 34, No: 0, noData: 0, filteredOut: 2});
        assert.deepEqual(legend.map(row => row.label), ["Yes", STATUS_COLORS.filteredOut.label]);
    });

    it("counts the status rows and keeps the interaction rows uncounted", () => {
        const legend = statusLegend({counts: {notSurveyed: 7, registered: 3, duplicate: 1}});
        assert.deepEqual(legend.map(row => [row.key, row.count]), [
            ["notSurveyed", 7], ["registered", 3], ["duplicate", 1], ["selected", undefined], ["searchHit", undefined],
        ]);
    });

    it("drops a status nothing is drawn in, duplicates included", () => {
        const legend = statusLegend({counts: {notSurveyed: 0, registered: 5, duplicate: 0}});
        assert.deepEqual(legend.map(row => row.key), ["registered", "selected", "searchHit"]);
    });

    it("every status colour is a hex value with a label", () => {
        _.forEach(STATUS_COLORS, entry => {
            assert.match(entry.fill, /^#[0-9a-fA-F]{6}$/);
            assert.match(entry.stroke, /^#[0-9a-fA-F]{6}$/);
            assert.isString(entry.label);
        });
    });

    it("duplicate labels read as counts", () => {
        assert.equal(duplicateLabel(2), "2 registrations");
    });
});

describe("answerLegend member counts", () => {
    it("carries the members matched alongside the houses coloured", () => {
        const rows = answerLegend({Filled: "#1F8A4C"}, {Filled: 4, noData: 1, filteredOut: 0}, {Filled: 7});
        const filled = _.find(rows, {key: "Filled"});
        assert.equal(filled.count, 4);
        assert.equal(filled.subCount, 7);
        assert.isUndefined(_.find(rows, {key: "noData"}).subCount);
    });

    it("leaves the rows alone when no member counts are given", () => {
        const rows = answerLegend({Filled: "#1F8A4C"}, {Filled: 4});
        assert.isUndefined(_.find(rows, {key: "Filled"}).subCount);
    });
});

describe("legendCountText", () => {
    it("is just the number for an ordinary row", () => {
        assert.equal(legendCountText({count: 4}), "4");
    });

    it("names both figures for a member roll-up, singular where it should be", () => {
        assert.equal(legendCountText({count: 4, subCount: 7}), "4 houses · 7 members");
        assert.equal(legendCountText({count: 1, subCount: 1}), "1 house · 1 member");
    });

    it("is empty for a row that was never counted", () => {
        assert.equal(legendCountText({}), "");
    });
});

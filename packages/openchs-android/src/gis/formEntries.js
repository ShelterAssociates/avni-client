// How a house's form entries are read, shared by the built-in filters (customFilters.js) and the
// filters an admin writes as conditions (ruleFilters.js), so both mean the same thing by "filled"
// and by "the stage a house has reached".
import _ from "lodash";
import {anchorTime} from "./customFilterLabels";
import {inWindow} from "./dateWindow";

// A member form is looked for on every member of the household; any other on the house itself.
export function entriesFor(record, definition) {
    if (definition.rollup === "member") {
        return _.compact(_.map(record.members, member => member.forms[definition.id]));
    }
    return _.compact([record.forms[definition.id]]);
}

export function filledEntries(record, definition, window) {
    return _.filter(entriesFor(record, definition),
        entry => entry.filled && inWindow(anchorTime(entry, definition), window));
}

// A structure with several households takes the first household's label.
export function firstPerKey(records, label) {
    const answerByKey = {};
    _.forEach(records, record => {
        if (!record.key || _.has(answerByKey, record.key)) return;
        const value = label(record);
        if (!_.isNil(value)) answerByKey[record.key] = value;
    });
    return answerByKey;
}

export function splitStages(stages) {
    return {
        progress: _.sortBy(_.filter(stages, stage => stage.kind !== "cancelled"), "order"),
        cancelled: _.filter(stages, {kind: "cancelled"}),
    };
}

// The furthest stage an entry has reached. Stages are ordered by the server; a cancelled stage
// wins over any progress stage, because an abandoned agreement is not progress.
export function reachedStage(entry, {progress, cancelled}, window) {
    if (!entry) return null;
    const ended = _.find(cancelled, stage => _.isFinite(entry.dates[stage.concept_uuid]));
    if (ended) return ended;
    return _.findLast(progress, stage => {
        const time = entry.dates[stage.concept_uuid];
        return _.isFinite(time) && inWindow(time, window);
    }) || null;
}

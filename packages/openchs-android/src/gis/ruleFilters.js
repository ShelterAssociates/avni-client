// The filters the office defines for itself on the GIS server: legend rows, each with the
// conditions a house must all meet ("form Toilet is filled", "toilet is not complete", "agreement
// more than 30 days ago"). The server only checks the wording and sends each condition as a small
// object; every house is worked out here, from the same per-household records the other filters
// read, so a custom filter costs no extra pass over Realm and is as fresh as the last sync.
//
// A house is counted under the first row it meets. A row with no conditions meets every house, so
// put last it catches whatever is left; a house that meets no row stays uncoloured.
//
// Pure functions, unit tested without Realm like the rest of the map filters.
import _ from "lodash";
import {assignAnswerColors} from "./colorCoding";
import {anchorTime} from "./customFilterLabels";
import {applyFollowUpFilter} from "./followUps";
import {entriesFor, filledEntries, firstPerKey, reachedStage, splitStages} from "./formEntries";

const WHEN = ["before", "after", "within_days", "older_days"];
const MEMBERSHIP = ["in", "not_in"];

// Every condition this build can evaluate. A filter carrying anything else comes from a newer
// server and is dropped whole: half a rule would colour the wrong houses with no sign of it.
const KNOWN = {
    answer: [...MEMBERSHIP, "answered", "unanswered"],
    number: ["gt", "gte", "lt", "lte", "eq"],
    date: WHEN,
    form: ["filled", "not_filled"],
    form_date: WHEN,
    stage: [...MEMBERSHIP, "reached", "not_reached"],
    follow_up: MEMBERSHIP,
};

const conditionsOf = filter => _.flatMap(filter.rows, row => row.all || []);

const understood = condition => _.isObject(condition) && _.includes(KNOWN[condition.type], condition.op);

const wellFormedRow = row => _.isObject(row) && _.isString(row.label) && row.label !== ""
    && (_.isNil(row.all) || _.isArray(row.all));

// Anything malformed is dropped here, before it can reach code that would throw on it.
export function parseRuleFilters(list) {
    if (!_.isArray(list)) return [];
    return _.filter(list, filter => _.isObject(filter) && filter.id && filter.label
        && _.isArray(filter.rows) && !_.isEmpty(filter.rows) && _.every(filter.rows, wellFormedRow)
        && _.every(conditionsOf(filter), understood));
}

// The questions whose answers the sweep must read for these filters, beyond the ones offered as filters themselves.
export function ruleConceptUuids(ruleFilters) {
    return _.uniq(_.compact(_.map(_.flatMap(ruleFilters, conditionsOf), "concept_uuid")));
}

// Only the filters whose every form, stage and follow-up is among the ones this worker has.
export function usableRuleFilters(ruleFilters, {formIds, stageFormIds, followUpIds}) {
    const available = condition => {
        switch (condition.type) {
            case "form":
            case "form_date":
                return formIds.has(condition.form_id);
            case "stage":
                return formIds.has(condition.form_id) && stageFormIds.has(condition.form_id);
            case "follow_up":
                return followUpIds.has(condition.rule_id);
            default:
                return true;
        }
    };
    return _.filter(ruleFilters, filter => _.every(conditionsOf(filter), available));
}

// Only the filters whose every question sits on a form this worker may view, which is the same
// rule the answer filters follow. A question is found by uuid, else by name (the phone can hold a
// concept under another uuid, as chosenConcepts allows), and the condition is then pointed at the
// phone's own uuid so the records' answers are found.
export function localRuleFilters(ruleFilters, readableConcepts) {
    const byUuid = new Set(_.map(readableConcepts, "uuid"));
    const nameKey = name => _.toLower(String(name || "").replace(/\s+/g, ""));
    const byName = _.keyBy(readableConcepts, concept => nameKey(concept.name));
    const local = condition => {
        if (!condition.concept_uuid || byUuid.has(condition.concept_uuid)) return condition;
        const found = condition.concept_name ? byName[nameKey(condition.concept_name)] : null;
        return found ? {...condition, concept_uuid: found.uuid} : null;
    };
    return _.compact(_.map(ruleFilters, filter => {
        const rows = _.map(filter.rows, row => ({...row, all: _.map(row.all || [], local)}));
        if (_.some(rows, row => _.some(row.all, _.isNil))) return null;
        return {...filter, rows};
    }));
}

function timeOf(value) {
    if (_.isNil(value) || value === "") return null;
    const time = new Date(value).getTime();
    return _.isFinite(time) ? time : null;
}

// "2026-04-01" as that whole day in the phone's own time zone.
function dayBounds(text) {
    const [year, month, day] = _.map(String(text).split("-"), Number);
    return {start: new Date(year, month - 1, day, 0, 0, 0, 0).getTime(), end: new Date(year, month - 1, day, 23, 59, 59, 999).getTime()};
}

// Days are whole calendar days on the phone: "in the last 30 days" is from the start of the day
// 30 days ago to the end of today, so a date answered as exactly 30 days ago is inside, not older.
function daysBack(now, days) {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - days);
    return start.getTime();
}

function endOfToday(now) {
    const end = new Date(now);
    end.setHours(23, 59, 59, 999);
    return end.getTime();
}

function timeMatches(time, {op, value}, now) {
    if (!_.isFinite(time)) return false;
    switch (op) {
        case "before":
            return time < dayBounds(value).start;
        case "after":
            return time > dayBounds(value).end;
        case "within_days":
            return time >= daysBack(now, value) && time <= endOfToday(now);
        case "older_days":
            return time < daysBack(now, value);
        default:
            return false;
    }
}

function numberMatches(raw, {op, value}) {
    const number = _.isString(raw) && raw.trim() === "" ? NaN : Number(raw);
    if (_.isNil(raw) || !_.isFinite(number)) return false;
    switch (op) {
        case "gt": return number > value;
        case "gte": return number >= value;
        case "lt": return number < value;
        case "lte": return number <= value;
        case "eq": return number === value;
        default: return false;
    }
}

const norm = text => _.toLower(_.trim(String(text)));

function hasValue(value) {
    return !_.isNil(value) && value !== "" && !(_.isArray(value) && _.isEmpty(value));
}

// Everything a filter's conditions need that is the same for every house, worked out once.
function prepare(filter, {records, definitions, now, answerName}) {
    const names = new Map();
    const nameOf = value => {
        if (!_.isString(value) || !answerName) return value;
        if (!names.has(value)) names.set(value, answerName(value) || value);
        return names.get(value);
    };
    const forms = _.keyBy(_.get(definitions, "forms", []), "id");
    const stagesByForm = _.mapValues(_.groupBy(_.get(definitions, "stages", []), "form_id"), splitStages);
    const followUpStates = {};
    _.forEach(conditionsOf(filter), condition => {
        if (condition.type !== "follow_up" || followUpStates[condition.rule_id]) return;
        const rule = _.find(_.get(definitions, "followUps", []), {id: condition.rule_id});
        followUpStates[condition.rule_id] = rule ? applyFollowUpFilter({records, rule, now}).answerByKey : {};
    });
    return {nameOf, forms, stagesByForm, followUpStates, now};
}

function answerMatches(record, condition, context) {
    const value = _.get(record.answers, condition.concept_uuid);
    const answered = hasValue(value);
    if (condition.op === "answered") return answered;
    if (condition.op === "unanswered") return !answered;
    const wanted = _.map(condition.answers, norm);
    const given = answered ? _.map(_.castArray(value), one => norm(context.nameOf(one))) : [];
    const among = _.some(given, one => _.includes(wanted, one));
    return condition.op === "in" ? among : !among;
}

function stageMatches(record, condition, context) {
    const definition = context.forms[condition.form_id];
    const split = context.stagesByForm[condition.form_id];
    if (!definition || !split) return false;
    const reached = reachedStage(_.first(entriesFor(record, definition)), split, null);
    if (condition.op === "in" || condition.op === "not_in") {
        const among = !!reached && _.includes(condition.stages, reached.label);
        return condition.op === "in" ? among : !among;
    }
    const target = _.find(split.progress, {label: _.first(condition.stages)});
    const got = !!target && !!reached && reached.kind !== "cancelled" && reached.order >= target.order;
    return condition.op === "reached" ? got : !got;
}

function meets(record, condition, context) {
    switch (condition.type) {
        case "answer":
            return answerMatches(record, condition, context);
        case "number":
            return numberMatches(_.get(record.answers, condition.concept_uuid), condition);
        case "date":
            return timeMatches(timeOf(_.get(record.answers, condition.concept_uuid)), condition, context.now);
        case "form": {
            const definition = context.forms[condition.form_id];
            const filled = !!definition && !_.isEmpty(filledEntries(record, definition, null));
            return condition.op === "filled" ? filled : !filled;
        }
        case "form_date": {
            const definition = context.forms[condition.form_id];
            return !!definition && _.some(filledEntries(record, definition, null),
                entry => timeMatches(anchorTime(entry, definition), condition, context.now));
        }
        case "stage":
            return stageMatches(record, condition, context);
        case "follow_up": {
            const state = _.get(context.followUpStates, [condition.rule_id, record.key]);
            const among = !!state && _.includes(condition.states, state);
            return condition.op === "in" ? among : !among;
        }
        default:
            return false;
    }
}

// {answerByKey, answerColors} in the shape every other map filter returns.
export function applyRuleFilter({records, filter, definitions, now = Date.now(), answerName = null}) {
    const context = prepare(filter, {records, definitions, now, answerName});
    const label = record => {
        const row = _.find(filter.rows, candidate => _.every(candidate.all || [], condition => meets(record, condition, context)));
        return row ? row.label : null;
    };
    const answerByKey = firstPerKey(records, label);
    // The admin's colour is kept as given, even when two rows share it on purpose; only a row
    // without one takes a palette colour.
    const ordered = _.uniq(_.map(filter.rows, "label"));
    const chosen = {};
    _.forEach(filter.rows, row => { if (row.color && !chosen[row.label]) chosen[row.label] = row.color; });
    const palette = assignAnswerColors(_.reject(ordered, label => chosen[label]));
    const shown = new Set(_.values(answerByKey));
    const answerColors = {};
    _.forEach(ordered, label => { if (shown.has(label)) answerColors[label] = chosen[label] || palette[label]; });
    return {answerByKey, answerColors};
}

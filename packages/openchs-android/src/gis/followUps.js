// Repeated visits and when they may stop - the menstrual cup follow-up is the first.
//
// AVNI schedules the next follow-up after every one, whatever was answered, so its own "scheduled"
// and "overdue" lists never say a member is finished and never say a cup should come back. The rule
// the team works to is sent by the GIS server ("follow_ups" in custom_filters) and answered here
// from the visits already on the phone:
//
//   done_after  good answers in a row  -> finished, no more visits
//   stop_after  other answers in total -> stopped (the cup is taken back)
//
// Counting the other answers in total, not in a row, is what stops a member who alternates from
// being followed up for ever. Pure functions over the records formRecords.js builds.
import _ from "lodash";
import {assignAnswerColors} from "./colorCoding";

export const FOLLOW_UP = {
    overdue: "Follow-up overdue",
    due: "Follow-up due",
    needed: "Follow-up needed",
    upcoming: "Waiting for next cycle",
};

const COLORS = {stop: "#C0392B", overdue: "#E67E22", due: "#F1C40F", needed: "#9B59B6", upcoming: "#3498DB", done: "#1F8A4C"};

const stopLabel = rule => rule.stop_label || "Stopped";
const doneLabel = rule => rule.done_label || "Done";

function hasValue(value) {
    return !_.isNil(value) && value !== "" && !(_.isArray(value) && _.isEmpty(value));
}

function isGood(value, rule) {
    return _.some(_.isArray(value) ? value : [value], answer => _.includes(rule.positive, answer));
}

// {state: "done" | "stop" | "open", round}. Visits are read oldest first and the first verdict
// reached stands: a member who finished is not reopened by a later visit. `round` is the visit that
// reached the verdict, or the next one to make while it is open.
export function followUpProgress(history, rule) {
    const doneAfter = rule.done_after || 2;
    const stopAfter = rule.stop_after || 3;
    let run = 0, others = 0, answered = 0;
    for (const visit of _.sortBy(history, entry => entry.date || 0)) {
        const value = _.get(visit.answers, rule.concept_uuid);
        if (!hasValue(value)) continue;
        answered++;
        if (isGood(value, rule)) {
            run++;
        } else {
            run = 0;
            others++;
        }
        if (run >= doneAfter) return {state: "done", round: answered};
        if (others >= stopAfter) return {state: "stop", round: answered};
    }
    return {state: "open", round: answered + 1};
}

// What the worker should do about one member (or house): the rule's verdict, or how urgent the next
// visit is by AVNI's own schedule. A scheduled visit only matters while the rule is still open.
export function followUpLabel(entry, rule, now) {
    const {state} = followUpProgress(_.get(entry, "history", []), rule);
    if (state === "stop") return stopLabel(rule);
    if (state === "done") return doneLabel(rule);
    const next = _.minBy(_.get(entry, "scheduled", []), visit => (_.isFinite(visit.earliest) ? visit.earliest : Infinity));
    if (!next) return FOLLOW_UP.needed;
    if (_.isFinite(next.max) && next.max < now) return FOLLOW_UP.overdue;
    if (_.isFinite(next.earliest) && next.earliest > now) return FOLLOW_UP.upcoming;
    return FOLLOW_UP.due;
}

// Whether the rule applies at all: anyone already visited, else only those the starting form says
// were given something to follow up (an enrolment with its cup date).
function isFollowed(subject, entry, rule) {
    if (!_.isEmpty(_.get(entry, "history"))) return true;
    if (!rule.starts_with_form_id) return !_.isNil(entry);
    const start = _.get(subject.forms, rule.starts_with_form_id);
    if (!start || !start.filled) return false;
    const dateConcept = rule.starts_with_date_concept_uuid;
    return !dateConcept || _.isFinite(_.get(start.dates, dateConcept));
}

// The house takes its most urgent member's label, and memberCounts says how many of its members
// share it - "4 houses · 7 members" in the legend.
export function applyFollowUpFilter({records, rule, now = Date.now()}) {
    const order = [stopLabel(rule), FOLLOW_UP.overdue, FOLLOW_UP.due, FOLLOW_UP.needed, FOLLOW_UP.upcoming, doneLabel(rule)];
    const byMember = rule.rollup === "member";
    const labelOf = subject => {
        const entry = _.get(subject.forms, rule.form_id);
        return isFollowed(subject, entry, rule) ? followUpLabel(entry, rule, now) : null;
    };
    const answerByKey = {};
    const memberCounts = {};
    _.forEach(records, record => {
        if (!record.key || _.has(answerByKey, record.key)) return;
        const labels = _.compact(_.map(byMember ? record.members : [record], labelOf));
        if (_.isEmpty(labels)) return;
        const label = _.minBy(labels, one => order.indexOf(one));
        answerByKey[record.key] = label;
        memberCounts[label] = (memberCounts[label] || 0) + _.filter(labels, one => one === label).length;
    });
    const answerColors = assignAnswerColors(order, {
        [order[0]]: COLORS.stop, [order[1]]: COLORS.overdue, [order[2]]: COLORS.due,
        [order[3]]: COLORS.needed, [order[4]]: COLORS.upcoming, [order[5]]: COLORS.done,
    });
    return byMember ? {answerByKey, answerColors, memberCounts} : {answerByKey, answerColors};
}

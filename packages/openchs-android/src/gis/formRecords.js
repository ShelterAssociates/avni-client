// One compact record per house, folded from the rows householdSweep.js gathered, so the
// form-completion, stage and date filters can be applied over and over without touching Realm again.
//
// The ids match the ones the GIS server sends in "custom_filters" ("enc:Household:Water",
// "penc:Household:Sanitation program:Daily Reporting", "enrol:Family Member:Menstrual hygiene"),
// so a definition and a record meet on a string and nothing has to be resolved at filter time.
import _ from "lodash";
import {structureKey} from "./structureNumber";
import {RANK} from "./householdSweep";

const nextTick = () => new Promise(resolve => setTimeout(resolve, 0));

export function formId(...parts) {
    return _.compact(parts).join(":");
}

// The date questions worth reading per form: the anchor a date window compares against and
// every stage date. Anything else stays unread, which is most of a 132-question form.
export function dateConceptsByForm({forms = [], stages = [], followUps = []} = {}) {
    const byForm = {};
    const add = (id, uuid) => {
        if (!id || !uuid) return;
        (byForm[id] = byForm[id] || new Set()).add(uuid);
    };
    _.forEach(forms, form => add(form.id, form.anchor_concept_uuid));
    _.forEach(stages, stage => add(stage.form_id, stage.concept_uuid));
    // The date that says who a follow-up rule applies to, e.g. the cup-giving date of the enrolment.
    _.forEach(followUps, rule => add(rule.starts_with_form_id, rule.starts_with_date_concept_uuid));
    return byForm;
}

// An answer wins by where it was recorded, not by when: a registration answer outranks an
// enrolment, which outranks a visit, and among visits the newest wins. This is the order
// answerIndex walked, and the legend counts depend on it. Empty answers take part in the
// ranking - an unanswered registration question still shadows a later visit - and are dropped
// at the end, as the old per-household answer index did.
function better(candidate, held) {
    if (!held) return true;
    if (candidate.rank !== held.rank) return candidate.rank < held.rank;
    if (candidate.rank !== RANK.visit) return false;  // first enrolment seen keeps it
    return (candidate.date || 0) > (held.date || 0);
}

function hasValue(value) {
    return !_.isNil(value) && value !== "" && !(_.isArray(value) && _.isEmpty(value));
}

function foldAnswers(subject, visits) {
    const best = {};
    const offer = (answers, rank, date) => _.forEach(answers, (value, uuid) => {
        const candidate = {value, rank, date};
        if (better(candidate, best[uuid])) best[uuid] = candidate;
    });
    offer(subject.answers, RANK.registration, null);
    _.forEach(visits, visit => offer(visit.answers, visit.rank, visit.date));
    const answers = {};
    _.forEach(best, (held, uuid) => {
        if (hasValue(held.value)) answers[uuid] = held.value;
    });
    return answers;
}

function entryFor(forms, id) {
    if (!forms[id]) forms[id] = {filled: false, date: null, filledBy: null, count: 0, dates: {}};
    return forms[id];
}

// `filled` follows the Avni model: the visit carries its own date and was not cancelled. The
// newest filled visit wins the date and the user; date answers merge across visits, because a
// phase date can arrive in a later Daily Reporting visit than the one that recorded the agreement.
function fold(visits, wanted = null) {
    const forms = {};
    _.forEach(visits, visit => {
        if (wanted && !wanted.has(visit.id)) return;
        const entry = entryFor(forms, visit.id);
        entry.count++;
        Object.assign(entry.dates, visit.dates);
        const filled = !_.isNil(visit.date) && _.isNil(visit.cancelDate);
        // Only a form a follow-up rule reads carries `history`: what each visit answered, and the
        // visits AVNI has scheduled that nobody has made or cancelled yet.
        if (visit.history) {
            if (filled) {
                (entry.history = entry.history || []).push({date: visit.date, answers: visit.history});
            } else if (_.isNil(visit.date) && _.isNil(visit.cancelDate)) {
                (entry.scheduled = entry.scheduled || []).push({earliest: visit.earliest, max: visit.max});
            }
        }
        if (!filled) return;
        entry.filled = true;
        if (entry.date === null || visit.date >= entry.date) {
            entry.date = visit.date;
            entry.filledBy = visit.filledBy || null;
        }
    });
    return forms;
}

function addRegistration(forms, subject, wanted, dateConcepts) {
    const id = formId("reg", subject.subjectType);
    if (!wanted.has(id)) return;
    const entry = entryFor(forms, id);
    entry.count = 1;
    entry.filled = true;
    entry.date = subject.registrationDate || null;
    Object.assign(entry.dates, _.pick(subject.dates || {}, Array.from(dateConcepts[id] || [])));
}

// Folded in chunks that yield to the UI: the reducer is cheap, but a slum can carry tens of
// thousands of rows and the map must stay responsive while this runs behind it.
export async function buildRecords({subjects, visits, memberLinks = [], definitions, chunk = 500, yieldFn = nextTick}) {
    const wanted = new Set(_.map(_.get(definitions, "forms"), "id"));
    const dateConcepts = dateConceptsByForm(definitions);
    // Grouped by household, not filtered by form: a visit of a form no filter asks about still
    // carries answers the answer filters colour by. fold() ignores the ones it does not want.
    const visitsBySubject = _.groupBy(visits, "subject");
    const membersByGroup = _.groupBy(memberLinks, "group");
    const records = [];
    for (let start = 0; start < subjects.length; start += chunk) {
        if (start > 0) await yieldFn();
        _.forEach(subjects.slice(start, start + chunk), subject => {
            const own = visitsBySubject[subject.uuid];
            const forms = fold(own, wanted);
            addRegistration(forms, subject, wanted, dateConcepts);
            const members = _.map(membersByGroup[subject.uuid], link => ({
                uuid: link.member,
                forms: fold(visitsBySubject[link.member], wanted),
            }));
            records.push({
                key: structureKey(subject.firstName),
                uuid: subject.uuid,
                occupancy: subject.occupancy === undefined ? null : subject.occupancy,
                forms,
                members,
                // The answer filters read this instead of walking the household a second time.
                answers: foldAnswers(subject, own),
            });
        });
    }
    return records;
}

// One sweep over a slum's data, serving every filter.
//
// Each row - a household, an enrolment, a visit - is read exactly once, and everything any filter
// could want is taken from it while it is open: the survey status, the structure's occupancy, the
// answers the answer filters colour by, and the dates and user the form filters need. Before this
// the same rows were read three times over, once per filter family, which is what made a large slum
// take minutes.
//
// Rows are fetched through indexed queries per collection rather than by walking each household's
// links: measured on a 7940-household slum, the same 27k encounters cost 241 ms that way against
// 1249 ms walking. Everything returned is a plain object, so the fold stays pure and testable.
import _ from "lodash";
import {formId} from "./formRecords";

const items = list => Array.from(list || []);  // Realm lists are iterable but not arrays

const quoted = names => "{" + _.map(names, name => '"' + String(name).replace(/"/g, '\\"') + '"').join(",") + "}";

function timeOf(value) {
    if (_.isNil(value) || value === "") return null;
    const time = new Date(value).getTime();
    return _.isFinite(time) ? time : null;
}

// Everything the sweep must look for, worked out once from the definitions and the offered concepts.
export function sweepPlan({definitions = null, concepts = [], occupancyConceptUuid = null, dateConcepts = {},
                           resolveAnswer = null, registrationConcepts = [], formConcepts = null} = {}) {
    const forms = _.get(definitions, "forms", []);
    const of = kind => _.filter(forms, {kind});
    const conceptUuids = new Set(_.compact(_.map(concepts, "uuid")));
    if (occupancyConceptUuid) conceptUuids.add(occupancyConceptUuid);
    // A question that only exists on the registration form cannot be answered in a visit, so the
    // visits need not have their observations read for it at all. With one chosen concept, that is
    // the difference between scanning 30k encounters' observations and scanning none.
    const onRegistration = new Set(_.compact(_.map(registrationConcepts, "uuid")));
    if (occupancyConceptUuid) onRegistration.add(occupancyConceptUuid);
    const visitConceptUuids = new Set([...conceptUuids].filter(uuid => !onRegistration.has(uuid)));
    // What a follow-up rule reads: the answer every visit of its form gave to one question.
    const historyConcepts = {};
    _.forEach(_.get(definitions, "followUps", []), rule => {
        if (!rule.form_id || !rule.concept_uuid) return;
        (historyConcepts[rule.form_id] = historyConcepts[rule.form_id] || new Set()).add(rule.concept_uuid);
    });
    return {
        conceptUuids,
        visitConceptUuids,
        historyConcepts,
        // {form id: Set of the concepts that form carries}, when the caller knows. A visit is then
        // only opened for the questions its own form can answer.
        formConcepts,
        visitConceptsByForm: {},
        occupancyConceptUuid,
        resolveAnswer,
        dateConcepts,
        formIds: new Set(_.map(forms, "id")),
        subjectTypes: _.uniq(_.compact(_.map(forms, "subject_type"))),
        encounterTypes: _.uniq(_.compact(_.map(of("enc"), "encounter_type"))),
        programEncounterTypes: _.uniq(_.compact(_.map(of("penc"), "encounter_type"))),
        programs: _.uniq(_.compact(_.map(of("enrol"), "program"))),
        needsMembers: _.some(forms, {rollup: "member"}),
    };
}

// The one place an observation list is read. Answers and dates come out of the same pass.
function readObservations(entity, conceptUuids, dateUuids) {
    const answers = {};
    const dates = {};
    const wantAnswers = conceptUuids && conceptUuids.size > 0;
    const wantDates = dateUuids && dateUuids.size > 0;
    if (!wantAnswers && !wantDates) return {answers, dates};
    _.forEach(items(entity.observations), observation => {
        const uuid = _.get(observation, "concept.uuid");
        if (!uuid) return;
        const wantedAnswer = wantAnswers && conceptUuids.has(uuid);
        const wantedDate = wantDates && dateUuids.has(uuid);
        if (!wantedAnswer && !wantedDate) return;
        const wrapper = observation.getValueWrapper();
        const value = wrapper && wrapper.getValue();
        // Empty answers are kept: an unanswered registration question still outranks a later visit,
        // which is how answerIndex behaved and what the legend counts depend on.
        if (wantedAnswer) answers[uuid] = value;
        if (wantedDate) {
            const time = timeOf(value);
            if (time !== null) dates[uuid] = time;
        }
    });
    return {answers, dates};
}

function labelAnswer(value, resolveAnswer) {
    if (_.isNil(value) || !resolveAnswer) return _.isNil(value) ? null : value;
    const one = answer => (_.isString(answer) ? (resolveAnswer(answer) || answer) : answer);
    return _.isArray(value) ? _.map(value, one) : one(value);
}

function subjectRow(subject, plan) {
    const id = formId("reg", _.get(subject, "subjectType.name"));
    const {answers, dates} = readObservations(subject, plan.conceptUuids, plan.dateConcepts[id]);
    // The occupancy rule is written in answer names, but a coded answer is stored as a concept uuid.
    const occupancy = plan.occupancyConceptUuid
        ? labelAnswer(answers[plan.occupancyConceptUuid], plan.resolveAnswer)
        : null;
    return {
        uuid: subject.uuid,
        firstName: subject.firstName,
        subjectType: _.get(subject, "subjectType.name"),
        registrationDate: timeOf(subject.registrationDate),
        occupancy: _.isUndefined(occupancy) ? null : occupancy,
        answers,
        dates,
    };
}

const NONE = new Set();

// The concepts worth reading on a visit of this form: the offered questions the form carries (all of
// them when nobody said what it carries), plus whatever a follow-up rule reads from it. Worked out
// once per form, because it is asked for every row.
function visitConcepts(plan, id) {
    if (!plan.visitConceptsByForm[id]) {
        const carried = _.get(plan.formConcepts, id);
        const answers = carried
            ? new Set([...plan.visitConceptUuids].filter(uuid => carried.has(uuid)))
            : plan.visitConceptUuids;
        const history = plan.historyConcepts[id] || NONE;
        plan.visitConceptsByForm[id] = {answers, history,
            all: history.size > 0 ? new Set([...answers, ...history]) : answers};
    }
    return plan.visitConceptsByForm[id];
}

function visitRow({id, subjectUuid, entity, dateField, rank, plan}) {
    const wanted = visitConcepts(plan, id);
    const {answers, dates} = readObservations(entity, wanted.all, plan.dateConcepts[id]);
    const row = {
        subject: subjectUuid,
        id,
        rank,
        date: timeOf(entity[dateField]),
        cancelDate: timeOf(entity.cancelDateTime),
        filledBy: entity.filledBy || null,
        answers,
        dates,
    };
    if (wanted.history.size === 0) return row;
    // A rule's question is kept apart, by answer name, and with when AVNI scheduled the visit for:
    // it describes this one visit, where `answers` are folded into one answer per household.
    row.answers = _.pickBy(answers, (value, uuid) => wanted.answers.has(uuid));
    row.history = {};
    wanted.history.forEach(uuid => {
        if (_.has(answers, uuid)) row.history[uuid] = labelAnswer(answers[uuid], plan.resolveAnswer);
    });
    row.earliest = timeOf(entity.earliestVisitDateTime);
    row.max = timeOf(entity.maxVisitDateTime);
    return row;
}

export const RANK = {registration: 0, enrolment: 1, visit: 2};

export const Cancelled = () => {
    const error = new Error("sweep cancelled");
    error.cancelled = true;
    return error;
};

const nextTick = () => new Promise(resolve => setTimeout(resolve, 0));

// Reading tens of thousands of rows in one unbroken loop blocks the JS thread for the whole sweep:
// the spinner still turns, because it is a native view, but nothing responds to a touch - not even
// the button that closes the screen. So every collection is walked in chunks that hand the thread
// back, and `isCancelled` is checked on the way so leaving the map actually stops the work.
//
// Handing the thread back is what makes the snapshot necessary. A live Realm collection moves under
// a writer: press sync while a sweep is running and the rows it is part-way through are reindexed or
// freed, and the next read segfaults inside librealm on the JS thread (SIGSEGV/SEGV_ACCERR - the app
// vanishes and comes back at the login screen). snapshot() gives a static view that a write cannot
// reshape, and isValid() skips the individual rows a write has since deleted.
function staticView(collection) {
    return _.isFunction(_.get(collection, "snapshot")) ? collection.snapshot() : collection;
}

function usable(row) {
    if (_.isNil(row)) return false;
    return _.isFunction(row.isValid) ? row.isValid() : true;
}

async function walk(collection, each, {chunk, yieldFn, isCancelled}) {
    const rows = staticView(collection);
    const total = rows.length;
    for (let start = 0; start < total; start += chunk) {
        if (start > 0) await yieldFn();
        if (isCancelled && isCancelled()) throw Cancelled();
        const end = Math.min(start + chunk, total);
        for (let i = start; i < end; i++) {
            const row = rows[i];
            if (usable(row)) each(row);
        }
    }
}

export async function sweep({services, slumUuid, subjectTypeName, subjects, plan,
                             chunk = 250, yieldFn = nextTick, isCancelled = null}) {
    const options = {chunk, yieldFn, isCancelled};
    const rows = [];
    const visits = [];
    const memberLinks = [];
    await walk(subjects, subject => rows.push(subjectRow(subject, plan)), options);

    const types = _.isEmpty(plan.subjectTypes) ? _.compact([subjectTypeName]) : plan.subjectTypes;
    if (_.isEmpty(types)) return {subjects: rows, visits, memberLinks};
    const inSlum = who => `voided = false AND ${who}.lowestAddressLevel.uuid = $0 AND ${who}.subjectType.name IN ${quoted(types)}`;

    if (!_.isEmpty(plan.encounterTypes)) {
        const query = `${inSlum("individual")} AND encounterType.name IN ${quoted(plan.encounterTypes)}`;
        await walk(services.encounter.filtered(query, slumUuid), visit => {
            const subject = visit.individual;
            if (!usable(subject)) return;
            const id = formId("enc", _.get(subject, "subjectType.name"), _.get(visit, "encounterType.name"));
            visits.push(visitRow({id, subjectUuid: subject.uuid, entity: visit, dateField: "encounterDateTime",
                rank: RANK.visit, plan}));
        }, options);
    }

    if (!_.isEmpty(plan.programs)) {
        const query = `${inSlum("individual")} AND program.name IN ${quoted(plan.programs)}`;
        await walk(services.programEnrolment.filtered(query, slumUuid), enrolment => {
            const subject = enrolment.individual;
            if (!usable(subject)) return;
            const id = formId("enrol", _.get(subject, "subjectType.name"), _.get(enrolment, "program.name"));
            visits.push(visitRow({id, subjectUuid: subject.uuid, entity: enrolment, dateField: "enrolmentDateTime",
                rank: RANK.enrolment, plan}));
        }, options);
    }

    if (!_.isEmpty(plan.programEncounterTypes)) {
        const query = `${inSlum("programEnrolment.individual")} AND encounterType.name IN ${quoted(plan.programEncounterTypes)}`;
        await walk(services.programEncounter.filtered(query, slumUuid), visit => {
            const enrolment = visit.programEnrolment;
            const subject = usable(enrolment) ? enrolment.individual : null;
            if (!usable(subject)) return;
            const id = formId("penc", _.get(subject, "subjectType.name"), _.get(enrolment, "program.name"),
                _.get(visit, "encounterType.name"));
            visits.push(visitRow({id, subjectUuid: subject.uuid, entity: visit, dateField: "encounterDateTime",
                rank: RANK.visit, plan}));
        }, options);
    }

    // Household -> its members, for the forms recorded on the member rather than the house.
    if (plan.needsMembers) {
        await walk(services.groupSubject.filtered("voided = false AND groupSubject.lowestAddressLevel.uuid = $0", slumUuid),
            link => {
                const group = link.groupSubject, member = link.memberSubject;
                if (usable(group) && usable(member)) memberLinks.push({group: group.uuid, member: member.uuid});
            }, options);
    }
    return {subjects: rows, visits, memberLinks};
}

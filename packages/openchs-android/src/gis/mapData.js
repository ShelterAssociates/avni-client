// Builds everything MapPickerScreen shows for one slum from the households
// registered there: the survey-status map, the list of filters that make
// sense for this slum and this user, and the answer map for one filter.
// Pure functions over plain objects so they are unit-tested without Realm.
import {Concept, Privilege} from "avni-models";
import _ from "lodash";
import {structureKey} from "./structureNumber";
import {combinedAnswerLabel, valueLabeller} from "./observationAnswers";
import {assignAnswerColors, duplicateLabel, orderAnswerLabels} from "./colorCoding";
import {presetAnswerColors} from "./filterColors";
import {applyCustomFilter, buildCustomCatalog, isCustomFilter} from "./customFilters";
import {arrangeFilters} from "./filterMenu";

export const DUPLICATES_FILTER_KEY = "__duplicates__";

export const STATUS = {registered: "registered", duplicate: "duplicate"};

// {structureKey: {status, uuids, count}} for the subjects of one slum. Two or
// more households on the same house number (two workers registering the same
// house offline, then both syncing) is a duplicate.
export function buildStatusMap(subjects) {
    const byKey = {};
    _.forEach(subjects, subject => {
        const key = structureKey(subject.firstName);
        if (!key) return;
        if (!byKey[key]) byKey[key] = {status: STATUS.registered, uuids: [], count: 0};
        byKey[key].uuids.push(subject.uuid);
        byKey[key].count++;
        if (byKey[key].count > 1) byKey[key].status = STATUS.duplicate;
    });
    return byKey;
}

// One household folded into an existing status map, for coming back from a registration form:
// re-walking every household of the slum to colour one new house costs seconds on a large slum.
// Returns a new map; the duplicate rule is the same one buildStatusMap applies.
export function mergeStatus(statusMap, subject) {
    const key = structureKey(_.get(subject, "firstName"));
    if (!key) return statusMap;
    const existing = statusMap[key];
    if (existing && _.includes(existing.uuids, subject.uuid)) return statusMap;
    const uuids = [...(existing ? existing.uuids : []), subject.uuid];
    return {
        ...statusMap,
        [key]: {status: uuids.length > 1 ? STATUS.duplicate : STATUS.registered, uuids, count: uuids.length},
    };
}

export function duplicateCount(statusMap) {
    return _.filter(statusMap, entry => entry.status === STATUS.duplicate).length;
}

// How many structures the map draws in each survey-status colour. Counted over the structures on
// the map, not over statusMap, which also holds households no structure covers.
export function statusCounts(statusMap, keysOnMap) {
    const counts = {notSurveyed: 0, registered: 0, duplicate: 0};
    _.forEach(keysOnMap, key => {
        const entry = statusMap[key];
        if (!entry) counts.notSurveyed++;
        else if (entry.status === STATUS.duplicate) counts.duplicate++;
        else counts.registered++;
    });
    return counts;
}

// The same for an active filter: one count per answer, plus the two greys the map also draws -
// a household that did not answer this question, and a structure nobody is registered on.
export function answerCounts(answerByKey, statusMap, keysOnMap) {
    const counts = {noData: 0, filteredOut: 0};
    _.forEach(keysOnMap, key => {
        const label = answerByKey[key];
        if (label) counts[label] = (counts[label] || 0) + 1;
        else if (statusMap[key]) counts.noData++;
        else counts.filteredOut++;
    });
    return counts;
}

// Whether this user's groups may see the answers of this subject type at
// all. Without it the map still shows registered/not-surveyed (needed to
// avoid duplicates) but offers no answer filters.
export function canViewSubjectType(privilegeService, subjectType) {
    if (privilegeService.hasAllPrivileges()) return true;
    const criteria = `privilege.name = '${Privilege.privilegeName.viewSubject}' AND privilege.entityType = '${Privilege.privilegeEntityType.subject}'`;
    return _.includes(privilegeService.allowedEntityTypeUUIDListForCriteria(criteria, "subjectTypeUuid"), subjectType.uuid);
}

// Coded questions of the form (top-level only: answers inside question
// groups are nested in their group's observation and are not searched here).
export function codedConceptsOnForm(form) {
    if (_.isNil(form)) return [];
    return _(form.getFormElementsOfType(Concept.dataType.Coded))
        .filter(formElement => _.isNil(formElement.groupUuid) && !_.isNil(formElement.concept))
        .map(formElement => formElement.concept)
        .uniqBy("uuid")
        .value();
}

export function codedConceptsOnForms(forms) {
    return _.uniqBy(_.flatMap(forms, codedConceptsOnForm), "uuid");
}

// Every top-level question of the form, whatever its type: what a visit of that form can answer.
// The answer filters only offer the coded ones, but a custom filter may also ask for a number or a date.
export function conceptsOnForm(form) {
    if (_.isNil(form)) return [];
    return _(Array.from(form.formElementGroups || []))
        .reject("voided")
        .flatMap(group => Array.from(group.formElements || []))
        .filter(formElement => !formElement.voided && _.isNil(formElement.groupUuid) && !_.isNil(formElement.concept))
        .map("concept")
        .uniqBy("uuid")
        .value();
}

export function conceptsOnForms(forms) {
    return _.uniqBy(_.flatMap(forms, conceptsOnForm), "uuid");
}

// How many households answered each concept, counted off the records the sweep already built.
function countAnswers(records) {
    const counts = {};
    _.forEach(records, ({answers}) => _.forEach(answers, (value, uuid) => { counts[uuid] = (counts[uuid] || 0) + 1; }));
    return counts;
}

// The filters to offer for this slum: one per coded question that at least
// one household here has answered (in form order), plus a duplicates filter
// when there are any. `canViewAnswers` false hides the concept filters.
// {filters, records}: the filters to offer (see above) and the per-household records every one of
// them was counted from. One sweep built those records; nothing here touches Realm.
//
// `answerName` turns a stored answer uuid into its name, for the custom filters whose conditions
// are written in answer names. The server's menu, when it sends one, then decides the order, the
// names and what is hidden; without one the order below stands.
export function buildFilterCatalog({concepts, statusMap, canViewAnswers = true, customDefinitions = null, records = [],
                                    answerName = null, mapFilters = []}) {
    const filters = [];
    const duplicates = duplicateCount(statusMap);
    if (duplicates > 0) {
        filters.push({key: DUPLICATES_FILTER_KEY, label: "Duplicates", kind: "duplicates", count: duplicates});
    }
    // What work is outstanding comes before what households answered: the dropdown is a long list,
    // and a worker looking for "which survey is missing" should not scroll past every question first.
    if (customDefinitions && canViewAnswers) {
        filters.push(...buildCustomCatalog({records, definitions: customDefinitions, answerName}));
    }
    if (canViewAnswers) {
        const counts = countAnswers(records);
        _.forEach(concepts, concept => {
            const count = counts[concept.uuid] || 0;
            if (count > 0) filters.push({key: concept.uuid, label: concept.name, kind: "concept", concept, count});
        });
    }
    return {filters: arrangeFilters(filters, _.get(customDefinitions, "menu"), mapFilters), records};
}

// Exactly the concepts an admin ticked on the GIS server (get_structures_for_avni "map_filters"),
// in that order. Nothing is chosen there -> every coded question is offered, as before.
//
// This is also what the sweep reads observations for, so the choice is a cost as well as a list: on
// a 7940-household slum, offering every question of every form meant 101 concepts and a build that
// ran for minutes, for a server that had ticked one.
export function chosenConcepts(concepts, mapFilters) {
    if (_.isEmpty(mapFilters)) return concepts;
    const norm = text => _.toLower(_.trim(text));
    const chosen = _.compact(mapFilters.map(({concept_uuid, concept_name}) =>
        _.find(concepts, c => c.uuid === concept_uuid) || _.find(concepts, c => norm(c.name) === norm(concept_name))));
    return _.uniqBy(chosen, "uuid");
}

function conceptAnswerNames(concept, conceptService) {
    return _(concept.answers)
        .sortBy(answer => _.isNil(answer.answerOrder) ? Number.MAX_SAFE_INTEGER : answer.answerOrder)
        .map(answer => {
            const uuid = _.get(answer, "concept.uuid");
            const answerConcept = uuid && conceptService.getConceptByUUID(uuid);
            return answerConcept ? answerConcept.name : _.get(answer, "concept.name");
        })
        .compact()
        .value();
}

// {answerByKey: {structureKey: label}, answerColors: {label: colour}} for a
// concept filter. A structure with several households takes the first
// household's answer.
export function applyConceptFilter({records, concept, conceptService, filterStyles = []}) {
    const answerByKey = {};
    const labels = valueLabeller(concept, conceptService);
    _.forEach(records, ({key, answers}) => {
        if (!key || _.has(answerByKey, key)) return;
        const label = combinedAnswerLabel(labels(_.get(answers, concept.uuid)));
        if (label) answerByKey[key] = label;
    });
    const ordered = orderAnswerLabels(_.values(answerByKey), conceptAnswerNames(concept, conceptService));
    return {answerByKey, answerColors: assignAnswerColors(ordered, presetAnswerColors(filterStyles, concept.name))};
}

// Same shape for the built-in duplicates filter: label = how many households
// share the number, so a legend row per count.
export function applyDuplicateFilter(statusMap) {
    const answerByKey = {};
    _.forEach(statusMap, (entry, key) => {
        if (entry.status === STATUS.duplicate) answerByKey[key] = duplicateLabel(entry.count);
    });
    const ordered = _.sortBy(_.uniq(_.values(answerByKey)), label => parseInt(label, 10));
    return {answerByKey, answerColors: assignAnswerColors(ordered)};
}

export function applyFilter(filter, {conceptService, statusMap, filterStyles, records, customDefinitions, window}) {
    if (filter.kind === "duplicates") return applyDuplicateFilter(statusMap);
    if (isCustomFilter(filter)) {
        const answerName = conceptService ? uuid => _.get(conceptService.getConceptByUUID(uuid), "name", null) : null;
        return applyCustomFilter(filter, {records, definitions: customDefinitions, window, answerName});
    }
    return applyConceptFilter({records, concept: filter.concept, conceptService, filterStyles});
}

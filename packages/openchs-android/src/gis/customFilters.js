// The filters the GIS server defines and the app answers from its own AVNI data: whether a form
// is filled, whether every required form is, how far toilet construction has got, whether the
// post form followed the pre form, and which login filled it.
//
// Pure functions over the records formRecords.js builds, so they run without Realm and are unit
// tested like the concept filters. Each returns the shape applyFilter already hands the map:
// {answerByKey, answerColors}, plus memberCounts for the filters that roll up from members.
import _ from "lodash";
import {assignAnswerColors} from "./colorCoding";
import {FILLED, NOT_FILLED} from "./customFilterLabels";
import {defaultWindowId, resolveWindow} from "./dateWindow";
import {applyFollowUpFilter} from "./followUps";
import {entriesFor, filledEntries, firstPerKey, reachedStage, splitStages} from "./formEntries";
import {applyRuleFilter, parseRuleFilters, usableRuleFilters} from "./ruleFilters";

export const KIND = {
    completion: "completion",
    completeness: "completeness",
    stage: "stage",
    pair: "impactPair",
    filledBy: "filledBy",
    anomaly: "anomaly",
    followUp: "followUp",
    rule: "rule",
};

export const UNEXPECTED_LABEL = "Nothing recorded";

export function parseDefinitions(geojson) {
    const block = _.get(geojson, "custom_filters");
    if (!_.isObject(block)) return null;
    return {
        preset: block.preset || {},
        forms: _.filter(block.forms, form => !_.isNil(form.id)),
        stages: block.stages || [],
        pairs: block.pairs || [],
        datePresets: block.date_presets || [],
        completeness: block.completeness || null,
        filledBy: _.get(block, "filled_by.enabled", false) === true,
        occupancy: block.occupancy || null,
        followUps: _.filter(block.follow_ups, rule => rule.id && rule.form_id && rule.concept_uuid),
        // The filters an admin wrote as conditions, and the order of the whole list; both absent
        // from an older server, which leaves the list exactly as it was.
        ruleFilters: parseRuleFilters(block.rule_filters),
        menu: _.isArray(block.menu) ? block.menu : null,
    };
}

// Forms are only expected where the structure is occupied: a shop or a locked house counts as
// neither filled nor missing, so it is left uncoloured instead of inflating "missing".
export function isOccupied(record, occupancy) {
    if (!occupancy || _.isEmpty(occupancy.occupied)) return true;
    const answer = record.occupancy;
    if (_.isNil(answer) || answer === "") return false;
    const answers = _.isArray(answer) ? answer : [answer];
    return _.some(answers, one => _.includes(occupancy.occupied, one));
}

// Avni's own access model decides which forms a worker may see: a group with no programme
// privileges gets household and encounter filters only. Dropping them here also keeps the Realm
// pass off forms nobody can open, which is most of the cost on a large slum.
// No access found means nothing is permitted: offering every form would show a worker forms they cannot open.
export function permittedForms(definitions, access) {
    if (!definitions) return definitions;
    const permitted = form => {
        const scope = _.get(access, [form.subject_type]);
        if (!scope) return false;
        if (form.program && !_.includes(scope.programs, form.program)) return false;
        if (!form.encounter_type) return true;
        const types = form.program ? scope.programEncounterTypes : scope.encounterTypes;
        return _.includes(types, form.encounter_type);
    };
    return withForms(definitions, _.filter(definitions.forms, permitted));
}

// A form of another subject type can never be filled for a house on this map, so it would only
// ever read "Not filled". Member forms stay when their subject type belongs to the map's households.
export function relevantForms(definitions, {subjectTypeName, memberSubjectTypeNames = []} = {}) {
    if (!definitions || !subjectTypeName) return definitions;
    const relevant = form => form.subject_type === subjectTypeName
        || (form.rollup === "member" && _.includes(memberSubjectTypeNames, form.subject_type));
    return withForms(definitions, _.filter(definitions.forms, relevant));
}

function withForms(definitions, forms) {
    const ids = new Set(_.map(forms, "id"));
    const stages = _.filter(definitions.stages, stage => ids.has(stage.form_id));
    const followUps = _.filter(definitions.followUps, rule => ids.has(rule.form_id));
    return {
        ...definitions,
        forms,
        stages,
        pairs: _.filter(definitions.pairs, pair => ids.has(pair.pre_form_id) && ids.has(pair.post_form_id)),
        followUps,
        // A custom filter is only offered whole: one form the worker may not see and it is gone,
        // rather than shown with part of its rule quietly never matching.
        ruleFilters: usableRuleFilters(definitions.ruleFilters, {
            formIds: ids, stageFormIds: new Set(_.map(stages, "form_id")), followUpIds: new Set(_.map(followUps, "id")),
        }),
        completeness: _.some(forms, "required") ? definitions.completeness : null,
    };
}

const KIND_WORDS = {reg: "registration", enrol: "enrolment", enc: "visit", penc: "programme visit"};

// Two forms the server names alike ("Monitoring Form" on two subject types, a registration and an
// enrolment both falling back to "Household") would read as one filter listed twice.
export function distinctLabels(forms) {
    const groups = _.groupBy(forms, "label");
    return _.map(forms, form => {
        const same = groups[form.label];
        if (_.size(same) < 2) return form;
        const subjectTypesDiffer = _.uniqBy(same, "subject_type").length === same.length;
        const qualifier = subjectTypesDiffer ? form.subject_type : (KIND_WORDS[form.kind] || form.kind);
        return qualifier ? {...form, label: `${form.label} (${qualifier})`} : form;
    });
}

function everFilled(records, definition) {
    return _.some(records, record => _.some(entriesFor(record, definition), "filled"));
}

// How many members, not houses, matched each label - a household of four with one cup given
// is one house and one member, and the legend says so.
function memberCounts(records, definition, window, label) {
    const counts = {};
    const seen = new Set();
    _.forEach(records, record => {
        if (!record.key || seen.has(record.key)) return;
        seen.add(record.key);
        const value = label(record);
        if (_.isNil(value)) return;
        counts[value] = (counts[value] || 0) + filledEntries(record, definition, window).length;
    });
    return counts;
}

export function applyCompletionFilter({records, definition, window, occupancy = null}) {
    const label = record => {
        if (!isOccupied(record, occupancy)) return null;
        if (_.isEmpty(entriesFor(record, definition)) && definition.rollup === "member") return NOT_FILLED;
        return _.isEmpty(filledEntries(record, definition, window)) ? NOT_FILLED : FILLED;
    };
    const answerByKey = firstPerKey(records, label);
    const colors = assignAnswerColors([FILLED, NOT_FILLED], {
        [FILLED]: _.get(definition, "colors.filled"),
        [NOT_FILLED]: _.get(definition, "colors.absent"),
    });
    const result = {answerByKey, answerColors: colors};
    if (definition.rollup === "member") result.memberCounts = memberCounts(records, definition, window, label);
    return result;
}

export function missingLabel(count) {
    if (count === 0) return "All filled";
    return count === 1 ? "1 missing" : `${count} missing`;
}

export function applyCompletenessFilter({records, definitions, window}) {
    const required = _.filter(definitions.forms, "required");
    if (_.isEmpty(required)) return {answerByKey: {}, answerColors: {}};
    const label = record => {
        if (!isOccupied(record, definitions.occupancy)) return null;
        return missingLabel(_.filter(required,
            definition => _.isEmpty(filledEntries(record, definition, windowFor(definition, definitions, window)))).length);
    };
    const answerByKey = firstPerKey(records, label);
    const ordered = _.sortBy(_.uniq(_.values(answerByKey)), label => (label === "All filled" ? -1 : parseInt(label, 10)));
    return {answerByKey, answerColors: assignAnswerColors(ordered, {"All filled": _.get(_.first(required), "colors.filled")})};
}

// A required form keeps its own default window inside the completeness roll-up until the
// worker picks one, so a current-financial-year form is not counted as missing for work
// done years ago.
function windowFor(definition, definitions, window) {
    return window === undefined ? defaultWindowOf(definition, definitions) : window;
}

function defaultWindowOf(definition, definitions) {
    return resolveWindow(defaultWindowId(definition.default_window, definitions.datePresets), definitions.datePresets);
}

// The furthest stage a house has reached; see reachedStage for how stages rank.
export function applyStageFilter({records, definition, stages, window}) {
    const split = splitStages(stages);
    const label = record => {
        const stage = reachedStage(_.first(entriesFor(record, definition)), split, window);
        return stage ? stage.label : null;
    };
    const answerByKey = firstPerKey(records, label);
    const ordered = _.map([...split.progress, ...split.cancelled], "label");
    const preset = _.fromPairs(_.map(stages, stage => [stage.label, stage.color]));
    return {answerByKey, answerColors: assignAnswerColors(ordered, preset)};
}

export const PAIR_LABELS = {both: "Both filled", preOnly: "Pre only", postOnly: "Post only"};

export function applyPairFilter({records, pair, definitions, window}) {
    const pre = _.find(definitions.forms, {id: pair.pre_form_id});
    const post = _.find(definitions.forms, {id: pair.post_form_id});
    if (!pre || !post) return {answerByKey: {}, answerColors: {}};
    const label = record => {
        const hasPre = !_.isEmpty(filledEntries(record, pre, window));
        const hasPost = !_.isEmpty(filledEntries(record, post, window));
        if (hasPre && hasPost) return PAIR_LABELS.both;
        if (hasPre) return PAIR_LABELS.preOnly;
        return hasPost ? PAIR_LABELS.postOnly : null;
    };
    const answerByKey = firstPerKey(records, label);
    const ordered = [PAIR_LABELS.preOnly, PAIR_LABELS.both, PAIR_LABELS.postOnly];
    return {answerByKey, answerColors: assignAnswerColors(ordered)};
}

// Who filled the form, from the record's own user field rather than a survey question. Only
// encounters carry it, so a registration-only filter has nothing to colour.
export function applyFilledByFilter({records, definition, window}) {
    const label = record => _(filledEntries(record, definition, window)).map("filledBy").compact().first() || null;
    const answerByKey = firstPerKey(records, label);
    const ordered = _.sortBy(_.uniq(_.values(answerByKey)));
    return {answerByKey, answerColors: assignAnswerColors(ordered)};
}

// The other way round: a structure that is not occupied but carries a form anyway. The legend row
// is the occupancy answer itself, so it is clear which category the stray data sits in.
export function applyAnomalyFilter({records, definitions, window}) {
    const occupancy = definitions.occupancy;
    if (!occupancy || _.isEmpty(occupancy.occupied)) return {answerByKey: {}, answerColors: {}};
    const label = record => {
        if (isOccupied(record, occupancy)) return null;
        const anyFilled = _.some(definitions.forms,
            definition => !_.isEmpty(filledEntries(record, definition, window)));
        if (!anyFilled) return null;
        const answer = _.isArray(record.occupancy) ? _.first(record.occupancy) : record.occupancy;
        return _.isNil(answer) || answer === "" ? UNEXPECTED_LABEL : String(answer);
    };
    const answerByKey = firstPerKey(records, label);
    const ordered = _.sortBy(_.uniq(_.values(answerByKey)));
    return {answerByKey, answerColors: assignAnswerColors(ordered)};
}

function countKeys(answerByKey) {
    return _.size(answerByKey);
}

// One catalog entry per filter the preset offers, in the shape the "Colour houses by"
// dropdown already renders. A filter nothing matches is left out, as the concept filters are.
export function buildCustomCatalog({records, definitions, answerName = null}) {
    if (!definitions) return [];
    definitions = {...definitions, forms: distinctLabels(definitions.forms)};
    const filters = [];
    const push = (filter, answerByKey) => {
        const count = countKeys(answerByKey);
        if (count > 0) filters.push({...filter, count});
    };
    _.forEach(definitions.forms, definition => {
        if (definition.show_as_filter === false) return;
        // A required form nobody filled yet is the work still to do; an optional one is only noise.
        if (!definition.required && !everFilled(records, definition)) return;
        const window = defaultWindowOf(definition, definitions);
        push({key: `${KIND.completion}:${definition.id}`, label: definition.label, kind: KIND.completion,
              definition, defaultWindow: defaultWindowId(definition.default_window, definitions.datePresets),
              hasDates: true, memberRollup: definition.rollup === "member"},
             applyCompletionFilter({records, definition, window, occupancy: definitions.occupancy}).answerByKey);
        const stages = _.filter(definitions.stages, {form_id: definition.id});
        if (!_.isEmpty(stages)) {
            push({key: `${KIND.stage}:${definition.id}`, label: `${definition.label} stage`, kind: KIND.stage,
                  definition, stages, defaultWindow: defaultWindowId(definition.default_window, definitions.datePresets),
                  hasDates: true},
                 applyStageFilter({records, definition, stages, window}).answerByKey);
        }
    });
    _.forEach(definitions.pairs, pair => {
        push({key: `${KIND.pair}:${pair.id}`, label: pair.label, kind: KIND.pair, pair, defaultWindow: "overall", hasDates: true},
             applyPairFilter({records, pair, definitions}).answerByKey);
    });
    // What still has to be done comes before what was done: one filter per rule, not one per form.
    _.forEach(definitions.followUps, rule => {
        push({key: `${KIND.followUp}:${rule.id}`, label: rule.label, kind: KIND.followUp, rule,
              defaultWindow: "overall", hasDates: false, memberRollup: rule.rollup === "member"},
             applyFollowUpFilter({records, rule}).answerByKey);
    });
    if (definitions.completeness) {
        push({key: KIND.completeness, label: definitions.completeness.label, kind: KIND.completeness,
              defaultWindow: defaultWindowId(definitions.completeness.default_window, definitions.datePresets),
              hasDates: true},
             applyCompletenessFilter({records, definitions}).answerByKey);
    }
    if (definitions.occupancy) {
        push({key: KIND.anomaly, label: "Filled but not occupied", kind: KIND.anomaly, defaultWindow: "overall",
              hasDates: true},
             applyAnomalyFilter({records, definitions}).answerByKey);
    }
    if (definitions.filledBy) {
        // Only the forms that count for completeness: one per form made this list twice as long.
        _.forEach(_.filter(definitions.forms, "required"), definition => {
            push({key: `${KIND.filledBy}:${definition.id}`, label: `${definition.label} filled by`, kind: KIND.filledBy,
                  definition, defaultWindow: defaultWindowId(definition.default_window, definitions.datePresets),
                  hasDates: true},
                 applyFilledByFilter({records, definition, window: defaultWindowOf(definition, definitions)}).answerByKey);
        });
    }
    // What the office defined for itself comes after everything built in, until the menu says otherwise.
    // One filter that cannot be worked out is left out on its own: it must never take the rest
    // of the list down with it.
    _.forEach(definitions.ruleFilters, ruleFilter => {
        let answerByKey;
        try {
            answerByKey = applyRuleFilter({records, filter: ruleFilter, definitions, answerName}).answerByKey;
        } catch (e) {
            return;
        }
        push({key: ruleFilter.id, label: ruleFilter.label, kind: KIND.rule, ruleFilter, defaultWindow: "overall", hasDates: false},
             answerByKey);
    });
    return filters;
}

export function applyCustomFilter(filter, {records, definitions, window, now, answerName = null}) {
    switch (filter.kind) {
        case KIND.rule:
            return applyRuleFilter({records, filter: filter.ruleFilter, definitions, now, answerName});
        case KIND.followUp:
            return applyFollowUpFilter({records, rule: filter.rule, now});
        case KIND.completion:
            return applyCompletionFilter({records, definition: filter.definition, window,
                occupancy: _.get(definitions, "occupancy")});
        case KIND.completeness:
            return applyCompletenessFilter({records, definitions, window});
        case KIND.stage:
            return applyStageFilter({records, definition: filter.definition, stages: filter.stages, window});
        case KIND.pair:
            return applyPairFilter({records, pair: filter.pair, definitions, window});
        case KIND.filledBy:
            return applyFilledByFilter({records, definition: filter.definition, window});
        case KIND.anomaly:
            return applyAnomalyFilter({records, definitions, window});
        default:
            return {answerByKey: {}, answerColors: {}};
    }
}

export function isCustomFilter(filter) {
    return _.includes(_.values(KIND), _.get(filter, "kind"));
}

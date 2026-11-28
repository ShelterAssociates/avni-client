// Answering a Subject question from the slum map: which houses can be picked, what a tap does, and
// how the picked set goes back into the form. Pure, so every click path is unit tested.
import _ from "lodash";
import {STATUS_COLORS} from "./colorCoding";
import {structureKey} from "./structureNumber";
import {registrationUsesMap} from "./mapRegistrationForms";

export const SELECTED = "Selected";
export const SELECTABLE = "Can be selected";
export const SELECTION_COLORS = {[SELECTED]: STATUS_COLORS.selected.fill, [SELECTABLE]: STATUS_COLORS.notSurveyed.fill};

// "household": the question's subject type is drawn on the map, a house is picked directly.
// "member": it is a member of a household type drawn on the map, a house is opened to pick its people.
// Subject types are plain {name, group, household}. With no map forms chosen on the GIS server, every
// group type is drawn on the map, as registration already assumes.
export function pickerTarget({subjectType, chosenMapTypeNames, groupTypesOfMember = []}) {
    if (!subjectType) return null;
    const onMap = type => (_.isEmpty(chosenMapTypeNames)
        ? !!(type.group || type.household)
        : registrationUsesMap(type.name, chosenMapTypeNames));
    if (onMap(subjectType)) return {kind: "household", mapSubjectTypeName: subjectType.name};
    const group = _.find(groupTypesOfMember, onMap);
    return group ? {kind: "member", mapSubjectTypeName: group.name} : null;
}

export function allowedFilter(answersToShow, answersToExclude) {
    const only = _.isEmpty(answersToShow) ? null : new Set(answersToShow);
    const except = new Set(answersToExclude || []);
    return uuid => !except.has(uuid) && (!only || only.has(uuid));
}

// households: [{uuid, number, name}] of the slum on screen; members: [{uuid, name, householdUuid}].
export function buildSelectionIndex({kind, households = [], members = [], isAllowed = () => true}) {
    const byKey = {};
    const byUuid = {};
    const add = (key, candidate) => {
        (byKey[key] = byKey[key] || []).push(candidate);
        byUuid[candidate.uuid] = candidate;
    };
    if (kind === "member") {
        const houses = _.keyBy(households, "uuid");
        _.forEach(members, member => {
            const house = houses[member.householdUuid];
            if (!house || !isAllowed(member.uuid)) return;
            add(structureKey(house.number), {uuid: member.uuid, label: member.name || "Member",
                number: house.number, household: house.name || ""});
        });
    } else {
        _.forEach(households, house => {
            if (!isAllowed(house.uuid)) return;
            add(structureKey(house.number), {uuid: house.uuid, label: house.name ? `#${house.number} · ${house.name}` : `#${house.number}`,
                number: house.number, household: house.name || ""});
        });
    }
    _.forEach(byKey, list => list.sort((a, b) => a.label.localeCompare(b.label)));
    return {kind, byKey, byUuid};
}

export function toggleSelection(selected, uuid, multi) {
    if (!multi) return _.first(selected) === uuid ? [] : [uuid];
    return _.includes(selected, uuid) ? _.without(selected, uuid) : [...selected, uuid];
}

// A household on its own house is picked by the tap; several households, or people, need a choice.
export function tapOutcome(index, structureId) {
    const candidates = index.byKey[structureKey(structureId)] || [];
    if (_.isEmpty(candidates)) return {type: "none"};
    if (index.kind === "household" && candidates.length === 1) return {type: "toggle", uuid: candidates[0].uuid};
    return {type: "choose", candidates};
}

export function selectionColouring(index, selected) {
    const picked = new Set(selected);
    const answerByKey = {};
    _.forEach(index.byKey, (candidates, key) => {
        answerByKey[key] = _.some(candidates, c => picked.has(c.uuid)) ? SELECTED : SELECTABLE;
    });
    return {answerByKey, answerColors: SELECTION_COLORS};
}

export function selectionCounts(answerByKey, keysOnMap) {
    const counts = {[SELECTED]: 0, [SELECTABLE]: 0};
    _.forEach(keysOnMap, key => {
        const label = answerByKey[key];
        if (label) counts[label] += 1;
    });
    return counts;
}

// The tray lists everything picked, including picks the map cannot show (another slum, no footprint).
export function trayItems(index, selected, describe = () => null) {
    return _.map(selected, uuid => index.byUuid[uuid] || describe(uuid) || {uuid, label: "Selected earlier", number: "", household: ""});
}

// Eligible picks whose house has no footprint: reachable from a list instead of the map.
export function candidatesOffMap(index, keysOnMap) {
    const onMap = new Set(keysOnMap);
    return _(index.byKey).pickBy((list, key) => !onMap.has(key)).values().flatten().value();
}

// The form's answer actions toggle, so going from `before` to `after` means toggling the difference:
// re-sending a house already chosen would untick it.
export function toggleDiff(before, after) {
    const was = _.compact(_.castArray(before || []));
    const now = _.compact(after || []);
    return [..._.difference(was, now), ..._.difference(now, was)];
}

// The slum to open on: the one most of the pickable subjects live in, else the first synced one.
export function initialSlumUuid(slums, addressUuids) {
    const synced = new Set(_.map(slums, "uuid"));
    const counted = _(addressUuids).filter(uuid => synced.has(uuid)).countBy().toPairs().maxBy(1);
    return counted ? counted[0] : _.get(_.first(slums), "uuid", null);
}

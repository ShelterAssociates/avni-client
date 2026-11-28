// The date window a custom filter is read through: a financial year the GIS server sent, a
// range the worker typed, or none at all.
//
// The financial years come from the server so the app never has to know when one starts.
import _ from "lodash";

export const OVERALL = "overall";

function endOfDay(value) {
    const date = new Date(value);
    date.setHours(23, 59, 59, 999);
    return date.getTime();
}

function startOfDay(value) {
    const date = new Date(value);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
}

export function windowFromRange(from, to) {
    const start = from ? startOfDay(from) : null;
    const end = to ? endOfDay(to) : null;
    if (!_.isFinite(start) && !_.isFinite(end)) return null;
    return {from: _.isFinite(start) ? start : -Infinity, to: _.isFinite(end) ? end : Infinity};
}

export function resolveWindow(selected, datePresets = []) {
    if (_.isNil(selected) || selected === OVERALL) return null;
    if (_.isObject(selected)) return windowFromRange(selected.from, selected.to);
    const preset = _.find(datePresets, {id: selected});
    return preset ? windowFromRange(preset.from, preset.to) : null;
}

// A window the worker has not chosen yet: the newest financial year for the filters that are
// about a project's progress, everything ever for "which survey is still missing".
export function defaultWindowId(defaultWindow, datePresets = []) {
    if (defaultWindow !== "current_fy") return OVERALL;
    return _.get(_.first(datePresets), "id", OVERALL);
}

export function inWindow(time, window) {
    if (!window) return true;
    if (!_.isFinite(time)) return false;
    return time >= window.from && time <= window.to;
}

export function windowChoices(datePresets = []) {
    return [{id: OVERALL, label: "Overall"}, ..._.map(datePresets, ({id, label}) => ({id, label}))];
}

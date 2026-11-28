import _ from "lodash";

const FORMAT = /^\d+(\.\d+)*$/;

export function isVersion(text) {
    return _.isString(text) && FORMAT.test(text.trim());
}

// Numeric, segment by segment: 1.10.0 is newer than 1.9.0, and 1.3 equals 1.3.0.
export function compareVersions(a, b) {
    const parts = text => _.map(String(text).trim().split("."), Number);
    const left = parts(a), right = parts(b);
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
        const diff = (left[i] || 0) - (right[i] || 0);
        if (diff !== 0) return diff < 0 ? -1 : 1;
    }
    return 0;
}

// Anything unreadable lets the app run: a typo on the server must never lock every surveyor out.
export function updateVerdict({installed, status, isDev = false}) {
    const ok = {type: "ok"};
    if (isDev || !status || !isVersion(installed)) return ok;
    const {min_version: required, latest_version: latest, message} = status;
    if (isVersion(required) && compareVersions(installed, required) < 0) {
        return {type: "blocked", installed, required, message};
    }
    if (isVersion(latest) && compareVersions(installed, latest) < 0) {
        return {type: "reminder", installed, latest};
    }
    return ok;
}

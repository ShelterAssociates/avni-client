// On disk so a blocked phone stays blocked across restarts and offline until a newer build is installed.
import RNFS from "react-native-fs";
import _ from "lodash";

export const APP_STATUS_FILE = `${RNFS.DocumentDirectoryPath}/gis/app_status.json`;

const listeners = new Set();

export async function loadAppStatus() {
    try {
        if (!(await RNFS.exists(APP_STATUS_FILE))) return null;
        return JSON.parse(await RNFS.readFile(APP_STATUS_FILE, "utf8"));
    } catch (e) {
        return null;
    }
}

export async function saveAppStatus(status) {
    const kept = _.pick(status, ["min_version", "latest_version", "message"]);
    await RNFS.writeFile(APP_STATUS_FILE, JSON.stringify(kept), "utf8");
    listeners.forEach(listener => listener(kept));
    return kept;
}

export function onAppStatus(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

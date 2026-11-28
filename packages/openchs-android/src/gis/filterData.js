// The swept per-household records, kept on disk per slum.
//
// Sweeping a large slum is the one expensive thing the map does. Doing it again on every open - or
// worse, while the worker stares at a dropdown - is what made the filters feel broken. So the
// result of the sweep is written down, and every later open rebuilds the whole filter list from it
// in memory, with every filter immediately usable. It is rebuilt only when the data behind it
// changes: another household, a local save, a sync, or a new preset from the GIS server.
import _ from "lodash";
import RNFS from "react-native-fs";

const DIRECTORY = `${RNFS.DocumentDirectoryPath}/gis`;

export function dataPath(avniUuid) {
    return `${DIRECTORY}/filterdata_${avniUuid}.json`;
}

export function dataKey({avniUuid, subjectTypeName, households, queueCount, lastLoaded, preset}) {
    return [avniUuid, subjectTypeName, households, queueCount, lastLoaded,
        _.get(preset, "name"), _.get(preset, "version")].join("|");
}

export function isFresh(stored, key) {
    return _.isObject(stored) && stored.key === key && _.isArray(stored.records);
}

export async function read(avniUuid, key) {
    try {
        const path = dataPath(avniUuid);
        if (!(await RNFS.exists(path))) return null;
        const stored = JSON.parse(await RNFS.readFile(path, "utf8"));
        return isFresh(stored, key) ? stored.records : null;
    } catch (e) {
        return null;  // a corrupt or half-written file just means sweeping again
    }
}

export async function write(avniUuid, key, records) {
    try {
        if (!_.isArray(records)) return false;
        await RNFS.mkdir(DIRECTORY);
        await RNFS.writeFile(dataPath(avniUuid), JSON.stringify({key, records}), "utf8");
        return true;
    } catch (e) {
        return false;
    }
}

export async function forget(avniUuid) {
    try {
        const path = dataPath(avniUuid);
        if (await RNFS.exists(path)) await RNFS.unlink(path);
    } catch (e) {
        // nothing to do: a stale file is caught by the key anyway
    }
}

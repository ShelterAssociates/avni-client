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

// `shape` names anything extra the records must carry (the follow-up rules in force), so a file
// swept before a rule arrived is not mistaken for one that holds its history.
export function dataKey({avniUuid, subjectTypeName, households, queueCount, lastLoaded, preset, shape = ""}) {
    const key = [avniUuid, subjectTypeName, households, queueCount, lastLoaded,
        _.get(preset, "name"), _.get(preset, "version")];
    return (shape ? [...key, shape] : key).join("|");
}

// A short, stable name for everything beyond the preset that decides what the records hold: the
// follow-up rules and the questions an admin chose. Either can change with no new preset version.
// `ruleConcepts` are the questions the custom filters read: the records must hold their answers too.
export function shapeOf({followUps = [], mapFilters = [], ruleConcepts = []} = {}) {
    const asked = _.sortBy(_.uniq(ruleConcepts));
    const parts = [..._.map(followUps, "id"), ..._.map(mapFilters, "concept_uuid"), ...asked];
    if (_.isEmpty(parts)) return "";
    let hash = 0;
    const text = parts.join(",");
    for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
    const counts = `${followUps.length}.${mapFilters.length}`;
    return `${_.isEmpty(asked) ? counts : `${counts}.${asked.length}`}.${hash}`;
}

// A short name for what the server's definitions say. The list built in memory is kept under it,
// so a menu reordered or a custom filter reworded on the server is drawn afresh from the stored
// records - no sweep - instead of the list arranged for the older definitions being shown again.
export function signature(value) {
    if (_.isNil(value)) return "";
    const text = JSON.stringify(value);
    let hash = 0;
    for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
    return `${text.length}.${hash}`;
}

// The list built in memory, one per slum. Each holds the slum's records, tens of thousands of them
// on a large slum, so a list built for older data is let go instead of being kept for the session.
export function rememberCatalog(store, avniUuid, key, catalog) {
    store[avniUuid] = {key, catalog};
}

export function recallCatalog(store, avniUuid, key) {
    const held = store[avniUuid];
    return held && held.key === key ? held.catalog : null;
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

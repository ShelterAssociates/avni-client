import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ActivityIndicator, TextInput, ScrollView, Modal, Alert } from 'react-native';
import { WebView } from 'react-native-webview';
import DropDownPicker from 'react-native-dropdown-picker';
import AppHeader from './common/AppHeader';
import CHSContainer from './common/CHSContainer';
import AvniIcon from './common/AvniIcon';
import Colors from './primitives/Colors';
import RNFS from 'react-native-fs';
import _ from 'lodash';
import { Form, GroupSubject, SubjectType } from 'avni-models';
import AbstractComponent from '../framework/view/AbstractComponent';
import Path from '../framework/routing/Path';
import TypedTransition from '../framework/routing/TypedTransition';
import General from '../utility/General';
import Perf from '../utility/perf';
import IndividualService from '../service/IndividualService';
import ConceptService from '../service/ConceptService';
import EntityService from '../service/EntityService';
import FormMappingService from '../service/FormMappingService';
import PrivilegeService from '../service/PrivilegeService';
import ProgramService from '../service/program/ProgramService';
import EncounterTypeService from '../service/EncounterTypeService';
import EntityQueueService from '../service/EntityQueueService';
import EntitySyncStatusService from '../service/EntitySyncStatusService';
import GisSyncService from '../service/GisSyncService';
import NoStructures from './gis/NoStructures';
import { structureKey, STRUCTURE_KEY_SOURCE } from '../gis/structureNumber';
import { STATUS_COLORS, ANSWER_STYLE, BOUNDARY_STYLE, DUPLICATE_STRIPES, statusLegend, answerLegend, legendCountText } from '../gis/colorCoding';
import { summariseSlum } from '../gis/slumSummary';
import * as filterData from '../gis/filterData';
import FullScreenLoader from './common/FullScreenLoader';
import { EXTRA_BLANK, EXTRA_ON_MAP, EXTRA_TAKEN, extraHouseholds, validateExtraHouse } from '../gis/extraHouseholds';
import { householdSummary, recentHouseholds } from '../gis/householdSummary';
import { parseDefinitions, permittedForms, relevantForms } from '../gis/customFilters';
import { SELECTED, SELECTABLE, SELECTION_COLORS, allowedFilter, buildSelectionIndex, candidatesOffMap, selectionColouring,
    selectionCounts, tapOutcome, toggleSelection, trayItems } from '../gis/subjectPicker';
import { buildRecords, dateConceptsByForm } from '../gis/formRecords';
import { sweep, sweepPlan } from '../gis/householdSweep';
import GroupSubjectService from '../service/GroupSubjectService';
import ProgramEncounterService from '../service/program/ProgramEncounterService';
import ProgramEnrolmentService from '../service/ProgramEnrolmentService';
import EncounterService from '../service/EncounterService';
import { OVERALL, resolveWindow, windowChoices } from '../gis/dateWindow';
import {
    STATUS, buildStatusMap, mergeStatus, buildFilterCatalog, applyFilter, canViewSubjectType,
    codedConceptsOnForms, conceptsOnForm, conceptsOnForms, statusCounts, answerCounts, chosenConcepts,
} from '../gis/mapData';
import { formConceptsFor, registrationOnly, viewableForms } from '../gis/viewableForms';
import { dropdownItems, hasHeadings } from '../gis/filterMenu';
import { localRuleFilters, ruleConceptUuids } from '../gis/ruleFilters';

const STATUS_FILTER = '__status__';
const EXTRA_MESSAGES = {
    [EXTRA_BLANK]: 'Type a house number.',
    [EXTRA_ON_MAP]: 'That house is on the map — pick it there instead.',
    [EXTRA_TAKEN]: 'A household is already registered on that number.',
};
const TOGGLABLE_STATUSES = ['notSurveyed', 'registered', 'duplicate'];  // selected/search are interaction states
const UNTOGGLABLE_FILTER_ROWS = ['noData', 'filteredOut'];  // greys the page colours by absence, not by label

// Filter lists per slum for this session, keyed by what they were built from.
const filterCatalogs = {};

// Sync renames the slum file aside while it writes the new one, so a stat can always lose the race.
async function fileMtime(path) {
    try {
        return String((await RNFS.stat(path)).mtime);
    } catch (e) {
        return null;
    }
}

// Parsed slum files for this session, keyed by path and invalidated when sync rewrites the file.
const slumFiles = {};
async function readSlumFile(path, mtime) {
    const t0 = Date.now();
    const cached = slumFiles[path];
    if (cached && cached.mtime === mtime) return cached.data;
    const text = await RNFS.readFile(path, 'utf8');
    const parsed = Perf.time('map.parseGeojson', () => JSON.parse(text), {bytes: text.length});
    // Summarised straight away so the 7849 parsed footprints can be collected: the Leaflet page
    // reads them from file:// itself and the app only ever needed the house numbers.
    const data = Perf.time('map.summarise', () => summariseSlum(parsed), {features: _.size(parsed.features)});
    Perf.mark('map.readGeojson', {ms: Date.now() - t0});
    Object.keys(slumFiles).forEach(key => delete slumFiles[key]);  // one slum in memory is enough on small phones
    slumFiles[path] = { mtime, data };
    return data;
}

// Satellite map of one slum's building footprints. The worker taps the house
// they are at; the structure number (or the already-registered household)
// goes back to RegisterView through CHSNavigator.invokeMapPickerCallback.
//
// Colours, the survey-status map and the filter list all come from src/gis:
// colorCoding.js (every colour, also injected into the Leaflet page below),
// mapData.js (status/duplicates, which filters this slum and user get, and
// the answer map of the active filter).
@Path('/mapPickerScreen')
class MapPickerScreen extends AbstractComponent {

    constructor(props, context) {
        super(props, context);
        const params = props.params || props;
        // Every Slum the worker has synced (their catchment); the picker starts on params.avniUuid.
        const slums = params.slums && params.slums.length > 0
            ? params.slums
            : [{ uuid: params.avniUuid, name: params.slumName }];
        const current = slums.find(s => s.uuid === params.avniUuid) || slums[0];
        this.openedAt = params.openedAt || Date.now();
        this.state = {
            slums,
            avniUuid: current.uuid,
            slumName: current.name,
            subjectTypeName: params.subjectTypeName,
            browse: params.mode === 'browse',
            select: params.mode === 'select',  // answering a Subject question: see gis/subjectPicker.js
            picked: _.get(params, 'selection.selected', []),
            selectionIndex: null,
            chooser: null,           // {number, candidates} while the worker picks among a house's people
            offMapOpen: false,
            slumPickerOpen: false,
            filterOpen: false,
            showLabels: false,
            showAllLabels: false,
            notice: null,            // one-line warning shown under the header
            legendOpen: true,        // collapsed on demand, to give the map the strip back
            duplicatePickerOpen: false,
            extraMenuOpen: false,
            extraListOpen: false,
            extraPromptOpen: false,
            extraNumber: '',
            extraError: null,
            geojson: null,
            center: null,
            noStructures: false,     // the latest sync brought none: NoStructures stands in for the map
            noStructuresMessage: '',
            recent: [],              // newest registrations of this slum, listed on that screen
            loading: true,
            filterLoading: false,
            selected: null,          // structure number tapped on the map
            selectedEntry: null,     // statusMap entry for it, or null when nobody is registered there
            household: null,         // householdSummary of the single household registered there
            statusMap: {},           // structureKey -> {status, uuids, count}
            filters: [],             // what the filter bar offers for this slum/user (mapData.buildFilterCatalog)
            activeFilter: null,
            answerByKey: {},         // structureKey -> answer label for the active filter
            answerColors: {},        // answer label -> colour; the legend is rendered from this
            hiddenAnswers: [],       // legend rows unticked for the active filter
            hiddenStatuses: [],      // legend rows unticked in the survey-status view
            records: [],             // each household's form records, so the custom filters apply without touching Realm
            customDefinitions: null, // the GIS server's custom_filters block for this slum
            loadingStage: 'mapReadingSlum',  // which message the loader shows
            filtersBuilt: false,     // false while state.filters is empty or came from the cache
            filtersBuilding: false,
            memberCounts: {},        // answer label -> members matched, for the filters that roll up from members
            dateWindowId: OVERALL,   // the date window the active filter is read through
            datePickerOpen: false,
            searchText: '',
        };
        this.webViewRef = React.createRef();
        this.selection = params.selection || null;
    }

    viewName() {
        return 'MapPickerScreen';
    }

    // The base class's hook, called from its componentDidMount; overriding that directly warns.
    onViewDidMount() {
        Perf.mark('map.mounted', {sinceOpen: Date.now() - this.openedAt});
        // Not inline: a multi-second block here starves the slide mid-flight and leaves the
        // OUTGOING screen frozen on screen (AbstractComponent's own note, avni-client#2054).
        // Released by the base class on unmount, with every other scene-transition listener.
        this.runAfterSceneTransition(() => this.loadLocalGeoJson());
    }

    componentWillUnmount() {
        if (!this.state.select) require('../utility/CHSNavigator').default.clearMapPickerCallback();
        super.componentWillUnmount();
    }

    // Coming back from a registration: the map is still mounted, so re-read what is registered now.
    didFocus() {
        super.didFocus();
        if (!this.focusedOnce) {
            this.focusedOnce = true;
            return;
        }
        this.reloadIfFileChanged();
    }

    // A sync that ran while this screen was open has rewritten the slum file; the map must draw the
    // structures of the latest sync, not the ones it was opened with.
    async reloadIfFileChanged() {
        const mtime = await fileMtime(GisSyncService.slumFilePath(this.state.avniUuid));
        if (mtime !== this.loadedMtime) {
            this.setState({ loading: true, loadingStage: 'mapReadingSlum' }, () => this.loadLocalGeoJson());
        } else if (this.state.geojson) {
            this.refreshStatus(this.state.selected);
        } else if (this.state.noStructures) {
            this.showNoStructures(this.state.noStructuresMessage);
        }
    }

    // Coming back from a registration form changes one house, so only that house is re-read.
    // Walking all 7940 households of a large slum to colour one of them costs seconds.
    refreshStatus(registeredNumber = null) {
        const statusMap = registeredNumber
            ? Perf.time('map.mergeStatus', () => this.statusWithHouse(registeredNumber))
            : Perf.time('map.refreshStatus', () => buildStatusMap(this.subjectsInCurrentSlum()));
        // Keep the cached page keyed to the new map so render does not rebuild the WebView and lose the view.
        if (this.html) this.html.statusMap = statusMap;
        const selectedEntry = this.state.selected ? statusMap[structureKey(this.state.selected)] || null : null;
        this.setState({ statusMap, selectedEntry, household: this.summarise(selectedEntry) }, () => {
            this.post({ type: 'updateStatus', statusMap });
            this.refreshFilters();
        });
    }

    statusWithHouse(houseNumber) {
        const key = structureKey(houseNumber);
        const here = this.subjectsInCurrentSlum();
        let merged = _.omit(this.state.statusMap, [key]);
        _.forEach(here, subject => {
            if (structureKey(subject.firstName) === key) merged = mergeStatus(merged, subject);
        });
        return merged;
    }

    // A household registered just now changes the filter counts, so the built list is stale. It is
    // dropped rather than rebuilt: the next dropdown open pays for it, and only if there is one.
    async refreshFilters() {
        if (this.state.select) return this.buildSelection();
        const active = this.state.activeFilter;
        this.setState({ filters: [], filtersBuilt: false, records: [] }, () => {
            if (!active || active === STATUS_FILTER) return;
            this.loadFilters().then(catalog => {
                const filter = catalog && _.find(catalog.filters, { key: active });
                if (filter) this.selectFilter(filter, this.state.dateWindowId);
            });
        });
    }

    // House numbers are only unique within a slum, so everything is built from the households of
    // this subject type registered in the slum on screen (voided excluded).
    subjectsInCurrentSlum() {
        const { avniUuid, subjectTypeName } = this.state;
        const criteria = [`voided = false`, `lowestAddressLevel.uuid = "${avniUuid}"`];
        if (subjectTypeName) criteria.push(`subjectType.name = "${subjectTypeName}"`);
        const results = this.context.getService(IndividualService).findAllByCriteria(criteria.join(' AND '));
        // Snapshotted at the source. A live Realm collection is reshaped by whoever writes next, and
        // this one is held across awaits (a file read, the sweep's chunk yields) while a sync may be
        // writing: reading it afterwards segfaults inside librealm on the JS thread and the app
        // disappears, coming back at the login screen. A static view cannot be reshaped.
        return _.isFunction(_.get(results, 'snapshot')) ? results.snapshot() : results;
    }

    // Status map + the filters that make sense here: coded questions of this subject type's
    // registration form that at least one household in this slum answered, shown only when the
    // user's groups may view the subject type; plus a duplicates filter when any exist.
    // Registration, enrolment and visit forms the user may see for this subject type: their coded questions are the filters.
    viewableForms(subjectType) {
        return viewableForms({
            subjectType,
            formMappingService: this.context.getService(FormMappingService),
            programService: this.context.getService(ProgramService),
            encounterTypeService: this.context.getService(EncounterTypeService),
        });
    }

    // What this worker's Avni groups may view, per subject type the preset mentions. General and
    // programme encounter types are asked for separately: getAllowedViewEncounterTypes drops the
    // general ones as soon as the user has any programme.
    mapSubjectTypes() {
        const {subjectTypeName} = this.state;
        const subjectType = subjectTypeName
            ? this.context.getService(EntityService).findByKey('name', subjectTypeName, SubjectType.schema.name)
            : null;
        const roles = subjectType ? this.context.getService(GroupSubjectService).getGroupRoles(subjectType) : [];
        return {subjectTypeName, memberSubjectTypeNames: _.uniq(_.compact(_.map(roles, 'memberSubjectType.name')))};
    }

    accessFor(subjectTypeNames) {
        const entityService = this.context.getService(EntityService);
        const programService = this.context.getService(ProgramService);
        const encounterTypeService = this.context.getService(EncounterTypeService);
        const access = {};
        _.forEach(_.uniq(_.compact(subjectTypeNames)), name => {
            const subjectType = entityService.findByKey('name', name, SubjectType.schema.name);
            if (!subjectType) return;
            if (!canViewSubjectType(this.context.getService(PrivilegeService), subjectType)) return;
            const programs = programService.getAllowedViewPrograms([subjectType]);
            access[name] = {
                programs: _.map(programs, 'name'),
                encounterTypes: _.map(encounterTypeService.getAllowedViewEncounterTypes([subjectType], []), 'name'),
                programEncounterTypes: _.map(encounterTypeService.getAllowedViewEncounterTypes([subjectType], programs), 'name'),
            };
        });
        return access;
    }

    // Per-household form records for the custom filters: one indexed query per kind, then a pure
    // fold. Walking every household's Realm lists instead cost minutes on a 7940-household slum.
    // One sweep over the slum, serving every filter: each household, enrolment and visit is read
    // once and everything any filter needs is taken from it then. The answer filters used to walk
    // the same households all over again, which is what made a large slum take minutes.
    async sweepRecords(subjects, definitions, concepts, registrationConcepts = [], formConcepts = null) {
        const slumUuid = this.state.avniUuid;
        const conceptService = this.context.getService(ConceptService);
        const plan = sweepPlan({
            definitions,
            concepts,
            registrationConcepts,
            formConcepts,
            occupancyConceptUuid: _.get(definitions, 'occupancy.concept_uuid', null),
            dateConcepts: dateConceptsByForm(definitions),
            resolveAnswer: uuid => {
                const concept = conceptService.getConceptByUUID(uuid);
                return concept ? concept.name : null;
            },
        });
        const sweptAt = Date.now();
        const swept = await sweep({
            services: {
                encounter: this.context.getService(EncounterService),
                programEncounter: this.context.getService(ProgramEncounterService),
                programEnrolment: this.context.getService(ProgramEnrolmentService),
                groupSubject: this.context.getService(GroupSubjectService),
            },
            slumUuid,
            subjectTypeName: this.state.subjectTypeName,
            subjects,
            plan,
            isCancelled: () => this._isUnmounted || this.state.avniUuid !== slumUuid,
        });
        Perf.mark('map.sweep', {ms: Date.now() - sweptAt, subjects: subjects.length,
            concepts: plan.conceptUuids.size});
        Perf.mark('map.sweptRows', {visits: swept.visits.length, members: swept.memberLinks.length});
        return buildRecords({
            subjects: swept.subjects,
            visits: swept.visits,
            memberLinks: swept.memberLinks,
            definitions,
        });
    }

    // The filter list is no longer built here: it walks the slum's encounters, and a worker who
    // only wants to find a house should never pay for it. renderControls builds it on first open.
    loadSlumData() {
        try {
            const subjects = Perf.time('map.subjects', () => this.subjectsInCurrentSlum());
            const statusMap = Perf.time('map.statusMap', () => buildStatusMap(subjects), {subjects: subjects.length});
            if (this.state.select) {
                this.setState({ statusMap, loading: false, loadingStage: null }, () => this.buildSelection(subjects));
                return;
            }
            this.setState({ statusMap, loading: false, loadingStage: null },
                () => setTimeout(() => this.loadFilters(subjects, statusMap, {onlyIfStored: true}), 0));
        } catch (e) {
            General.logError('MapPickerScreen', e);
            this.setState({ statusMap: {}, filters: [], loading: false, loadingStage: null });
        }
    }

    async loadFilters(subjects = null, statusMap = null, {onlyIfStored = false} = {}) {
        try {
            return await this.buildFilterList(subjects, statusMap, onlyIfStored);
        } catch (e) {
            if (e && e.cancelled) {
                Perf.mark('map.sweepCancelled');
            } else {
                // Without this the dropdown sits on "Preparing filters..." for ever with nothing logged.
                General.logError('MapPickerScreen', e);
            }
            if (!this._isUnmounted) this.setState({filtersBuilding: false, filtersBuilt: false});
            return null;
        }
    }

    async buildFilterList(subjects, statusMap, onlyIfStored = false) {
        const { avniUuid, subjectTypeName } = this.state;
        subjects = subjects || this.subjectsInCurrentSlum();
        statusMap = statusMap || this.state.statusMap;
        const published = relevantForms(parseDefinitions(this.state.geojson), this.mapSubjectTypes());
        const access = published ? this.accessFor(_.map(published.forms, 'subject_type')) : {};
        // Narrowed once more further down, to the custom filters whose questions this worker may read.
        let customDefinitions = permittedForms(published, access);
        if (published) {
            const everything = this.context.getService(PrivilegeService).hasAllPrivileges();
            General.logDebug('MapPickerScreen', `custom filters: ${published.forms.length} defined, `
                + `${_.get(customDefinitions, 'forms.length', 0)} permitted by this user's groups`
                + ` (hasAllPrivileges=${everything})`);
            _.forEach(access, (scope, subjectType) => General.logDebug('MapPickerScreen',
                `access ${subjectType}: programs=[${scope.programs}] encounters=[${scope.encounterTypes}]`
                + ` programEncounters=[${scope.programEncounterTypes}]`));
        }
        // Local edits grow the upload queue and a sync moves the last-loaded time, so either change
        // rebuilds. The preset version is in the key too: a new definition can arrive without either moving.
        const cacheKey = filterData.dataKey({
            avniUuid, subjectTypeName, households: subjects.length,
            queueCount: this.context.getService(EntityQueueService).getTotalQueueCount(),
            lastLoaded: this.context.getService(EntitySyncStatusService).getLastLoaded(),
            preset: _.get(customDefinitions, 'preset'),
            // A new follow-up rule or a newly chosen question needs the slum read again, even
            // though neither moves the preset version.
            shape: filterData.shapeOf({
                followUps: _.get(customDefinitions, 'followUps'),
                mapFilters: _.get(this.state.geojson, 'map_filters'),
                ruleConcepts: ruleConceptUuids(_.get(customDefinitions, 'ruleFilters')),
            }),
        });
        // The list in memory also depends on what the definitions say - the menu's order and names,
        // a custom filter's rows - none of which change the stored records. So it is kept under the
        // definitions too: a menu edited on the server redraws the list from the file, with no sweep.
        const catalogKey = `${cacheKey}|${filterData.signature(customDefinitions)}`;
        const remembered = filterData.recallCatalog(filterCatalogs, avniUuid, catalogKey);
        if (remembered) {
            this.setState({...remembered, filtersBuilt: true, filtersBuilding: false});
            return remembered;
        }
        try {
            const t0 = Date.now();
            const stored = await filterData.read(avniUuid, cacheKey);
            if (stored) Perf.mark('map.filterDataReused', {records: stored.length});
            // Opening the map only rebuilds from a file that is already there; sweeping the slum
            // waits until the worker actually asks for the filters.
            if (!stored && onlyIfStored) return null;
            const subjectType = subjectTypeName
                ? this.context.getService(EntityService).findByKey('name', subjectTypeName, SubjectType.schema.name)
                : null;
            const canViewAnswers = subjectType ? canViewSubjectType(this.context.getService(PrivilegeService), subjectType) : false;
            const forms = subjectType ? this.viewableForms(subjectType) : { registration: null, others: [], byId: {} };
            const concepts = chosenConcepts(codedConceptsOnForms([forms.registration, ...forms.others]),
                _.get(this.state.geojson, 'map_filters', []));
            // A custom filter is offered only when every question it asks sits on a form this worker
            // may view - the rule the answer filters follow. Its questions are then read in the same
            // sweep, without being offered as filters themselves.
            const readable = conceptsOnForms([forms.registration, ...forms.others]);
            if (customDefinitions) {
                customDefinitions = {...customDefinitions, ruleFilters: localRuleFilters(
                    customDefinitions.ruleFilters, readable)};
            }
            const asked = new Set(ruleConceptUuids(_.get(customDefinitions, 'ruleFilters')));
            const sweptConcepts = _.uniqBy([...concepts, ..._.filter(readable, concept => asked.has(concept.uuid))], 'uuid');
            // Only a question no visit form carries may be left out of the visit scan: "Do you have a
            // toilet at home?" is on the registration form and on the Sanitation visit that answers it.
            // Questions of every type are compared, since a custom filter may read a number or a date.
            const registrationConcepts = registrationOnly(
                conceptsOnForms([forms.registration]), conceptsOnForms(forms.others));
            const formConcepts = formConceptsFor({
                byId: forms.byId, conceptsOn: conceptsOnForm, definitions: customDefinitions });
            const onlyOnRegistration = _.every(sweptConcepts,
                concept => _.some(registrationConcepts, {uuid: concept.uuid}));
            Perf.mark('map.filterInputs', {concepts: sweptConcepts.length, onlyOnRegistration,
                ruleFilters: _.get(customDefinitions, 'ruleFilters.length', 0),
                customForms: _.get(customDefinitions, 'forms.length', 0), subjects: subjects.length});
            const sweptAt = Date.now();
            const records = stored || (canViewAnswers
                ? await this.sweepRecords(subjects, customDefinitions, sweptConcepts, registrationConcepts, formConcepts)
                : []);
            const sweepMs = Date.now() - sweptAt;
            const catalogAt = Date.now();
            const conceptService = this.context.getService(ConceptService);
            const catalog = buildFilterCatalog({
                concepts,
                statusMap,
                canViewAnswers,
                customDefinitions,
                records,
                answerName: uuid => _.get(conceptService.getConceptByUUID(uuid), 'name', null),
                mapFilters: _.get(this.state.geojson, 'map_filters', []),
            });
            Perf.mark('map.filterCatalog', {ms: Date.now() - t0, filters: catalog.filters.length,
                records: catalog.records.length, sweepMs, foldMs: Date.now() - catalogAt});
            catalog.customDefinitions = customDefinitions;
            filterData.rememberCatalog(filterCatalogs, avniUuid, catalogKey, catalog);
            if (this.state.avniUuid === avniUuid) {
                this.setState({...catalog, filtersBuilt: true, filtersBuilding: false});
            }
            // Written down so every later open rebuilds the whole list from it in memory, with
            // every filter usable at once, instead of sweeping the slum again.
            if (!stored && canViewAnswers) filterData.write(avniUuid, cacheKey, records);
            return catalog;
        } catch (e) {
            General.logError('MapPickerScreen', e);
            this.setState({filtersBuilding: false});
        }
    }

    // The list is built the first time the worker opens the dropdown, never on the way in.
    // Sweeping takes a while on a large slum, so the dropdown is closed and the overlay says what
    // is happening. A list the worker can tap but nothing responds to is worse than an honest wait.
    buildFiltersOnDemand() {
        if (this.state.filtersBuilt || this.state.filtersBuilding) return;
        this.setState({filtersBuilding: true, filterOpen: false},
            () => setTimeout(() => this.loadFilters(), 0));
    }

    switchSlum(slum) {
        if (slum.uuid === this.state.avniUuid) {
            this.setState({ slumPickerOpen: false });
            return;
        }
        this.setState({
            avniUuid: slum.uuid,
            slumName: slum.name,
            slumPickerOpen: false,
            duplicatePickerOpen: false,
            loading: true,
            geojson: null,
            center: null,
            selected: null,
            selectedEntry: null,
            household: null,
            searchText: '',
            statusMap: {},
            filters: [],
            hiddenStatuses: [],
            activeFilter: null,
            answerByKey: {},
            answerColors: {},
            records: [],
            customDefinitions: null,
            memberCounts: {},
            dateWindowId: OVERALL,
            loadingStage: 'mapReadingSlum',
            filtersBuilt: false,
            filtersBuilding: false,
            selectionIndex: null,
            chooser: null,
            offMapOpen: false,
        }, () => this.loadLocalGeoJson());
    }

    async selectFilter(filter, dateWindowId) {
        if (!filter) {
            this.pushFilter(null, {}, {});
            return;
        }

        // Each custom filter opens on its own window - this financial year for a project's
        // progress, everything ever for which survey is still missing - until the worker picks one.
        const windowId = dateWindowId || filter.defaultWindow || OVERALL;
        this.setState({ filterLoading: true, activeFilter: filter.key, dateWindowId: windowId });
        // Let the loading overlay paint before walking every household.
        setTimeout(() => {
            try {
                const { answerByKey, answerColors, memberCounts } = Perf.time('map.applyFilter', () => applyFilter(filter, {
                    conceptService: this.context.getService(ConceptService),
                    statusMap: this.state.statusMap,
                    filterStyles: _.get(this.state.geojson, 'filters', []),
                    records: this.state.records,
                    customDefinitions: this.state.customDefinitions,
                    window: resolveWindow(windowId, _.get(this.state.customDefinitions, 'datePresets', [])),
                }));
                this.pushFilter(filter.key, answerByKey, answerColors, [], memberCounts);
            } catch (e) {
                General.logError('MapPickerScreen', e);
                this.pushFilter(null, {}, {});
            }
        }, 50);
    }

    selectDateWindow(dateWindowId) {
        const filter = _.find(this.state.filters, { key: this.state.activeFilter });
        if (filter) this.selectFilter(filter, dateWindowId);
    }

    activeFilterEntry() {
        return _.find(this.state.filters, { key: this.state.activeFilter });
    }

    pushFilter(activeFilter, answerByKey, answerColors, hiddenAnswers = [], memberCounts = {}) {
        this.setState({ activeFilter, answerByKey, answerColors, hiddenAnswers, memberCounts: memberCounts || {}, filterLoading: false }, () => {
            this.post({ type: 'updateFilter', answerByKey, answerColors, hiddenAnswers });
        });
    }

    toggleLegendRow(key) {
        const { activeFilter, answerByKey, answerColors, hiddenAnswers, hiddenStatuses } = this.state;
        if (activeFilter) {
            this.pushFilter(activeFilter, answerByKey, answerColors, _.xor(hiddenAnswers, [key]));
        } else {
            const next = _.xor(hiddenStatuses, [key]);
            this.setState({ hiddenStatuses: next });
            this.post({ type: 'hideStatuses', hiddenStatuses: next });
        }
    }

    async loadLocalGeoJson() {
        try {
            const { avniUuid } = this.state;
            if (!avniUuid) {
                alert('No slum UUID received. Cannot load map.');
                this.goBack();
                return;
            }
            const path = GisSyncService.slumFilePath(avniUuid);
            const mtime = await fileMtime(path);
            this.loadedMtime = mtime;
            if (mtime === null) {
                this.showNoStructures(`No map data for ${this.state.slumName} yet. Sync to download its structures.`);
                return;
            }
            const data = await readSlumFile(path, mtime);
            if (!data.center) {
                this.showNoStructures(`The latest sync brought no structures for ${this.state.slumName}.`);
                return;
            }
            // Committed before the households are read so the loader can say what it is doing; the
            // setTimeout lets that message paint before the next blocking stage starts.
            this.setState({ geojson: data, center: data.center, notice: null, noStructures: false,
                loadingStage: 'mapColouringHouses' },
                () => setTimeout(() => this.loadSlumData(), 0));
        } catch (e) {
            alert('Error loading map: ' + e.message);
            this.setState({ loading: false });
        }
    }

    // No structures to tap, so the extra-household flow is the whole screen. The status map is still
    // built: it is what stops a second household being registered on a number already taken.
    showNoStructures(message) {
        const subjects = this.subjectsInCurrentSlum();
        this.setState({
            noStructures: true, noStructuresMessage: message, loading: false, notice: null,
            geojson: null, center: null, filters: [], activeFilter: null,
            statusMap: buildStatusMap(subjects), recent: recentHouseholds(subjects),
        }, () => { if (this.state.select) this.buildSelection(subjects); });
    }

    goBack() {
        TypedTransition.from(this).goBack();
    }

    // existingUuid: the household to open (chosen from the duplicate list when there are several).
    // Households and registrations both open on top of the map, so Back returns to the same slum,
    // filter and selection the worker was exploring instead of unwinding to the register page.
    handleConfirm(existingUuid) {
        const { selected, selectedEntry, avniUuid } = this.state;
        const CHSNavigator = require('../utility/CHSNavigator').default;
        const uuid = existingUuid || (selectedEntry ? selectedEntry.uuids[0] : null);
        if (uuid) {
            this.setState({ duplicatePickerOpen: false });
            CHSNavigator.navigateToIndividualRegistrationDetails(this, uuid, null);
            return;
        }
        CHSNavigator.invokeMapPickerCallback(selected, null, avniUuid);
    }

    onConfirmPressed() {
        const { selectedEntry } = this.state;
        if (selectedEntry && selectedEntry.count > 1) {
            this.setState({ duplicatePickerOpen: true });
        } else {
            this.handleConfirm();
        }
    }

    post(message) {
        if (this.webViewRef.current) this.webViewRef.current.postMessage(JSON.stringify(message));
    }

    // "all" numbers every house and wins over "filter" when both are ticked.
    toggleLabels(key) {
        const next = { showLabels: this.state.showLabels, showAllLabels: this.state.showAllLabels, [key]: !this.state[key] };
        this.setState(next);
        this.post({ type: 'showLabels', show: next.showLabels, all: next.showAllLabels });
    }

    clearSelection() {
        this.setState({ selected: null, selectedEntry: null, household: null });
        this.post({ type: 'clearSelection' });
    }

    summarise(entry) {
        if (!entry || entry.count !== 1) return null;
        const individual = this.context.getService(IndividualService).findByUUID(entry.uuids[0]);
        const concepts = this.state.filters.filter(f => f.kind === 'concept').map(f => f.concept);
        return individual ? householdSummary(individual, concepts, this.context.getService(ConceptService)) : null;
    }

    membersInCurrentSlum() {
        const { avniUuid, subjectTypeName } = this.state;
        const rows = this.context.getService(GroupSubjectService).getAll(GroupSubject.schema.name).filtered(
            'voided = false AND membershipEndDate = null AND memberSubject.voided = false AND groupSubject.voided = false'
            + ' AND groupSubject.lowestAddressLevel.uuid = $0 AND groupSubject.subjectType.name = $1', avniUuid, subjectTypeName);
        return _.map(Array.from(rows), row => ({
            uuid: row.memberSubject.uuid, name: row.memberSubject.nameString, householdUuid: row.groupSubject.uuid,
        }));
    }

    buildSelection(subjects = null) {
        const { kind, answersToShow, answersToExclude } = this.selection;
        const households = _.map(Array.from(subjects || this.subjectsInCurrentSlum()),
            subject => ({ uuid: subject.uuid, number: subject.firstName, name: _.trim(subject.lastName) }));
        const members = kind === 'member' ? this.membersInCurrentSlum() : [];
        const selectionIndex = buildSelectionIndex({ kind, households, members, isAllowed: allowedFilter(answersToShow, answersToExclude) });
        this.setState({ selectionIndex }, () => this.pushSelection());
    }

    pushSelection() {
        const { selectionIndex, picked } = this.state;
        if (!selectionIndex) return;
        const { answerByKey, answerColors } = selectionColouring(selectionIndex, picked);
        this.setState({ answerByKey, answerColors }, () => {
            this.post({ type: 'updateFilter', answerByKey, answerColors, hiddenAnswers: [], force: true });
            this.post({ type: 'clearSelection' });
        });
    }

    // A search only finds the house; picking stays a deliberate tap.
    onSelectionTap(structureId, search) {
        if (search) return;
        const outcome = tapOutcome(this.state.selectionIndex || { byKey: {} }, structureId);
        if (outcome.type === 'toggle') {
            this.togglePick(outcome.uuid);
        } else if (outcome.type === 'choose') {
            this.post({ type: 'clearSelection' });
            this.setState({ chooser: { number: structureId, candidates: outcome.candidates }, notice: null });
        } else {
            this.post({ type: 'clearSelection' });
            this.setState({ notice: `#${structureId}: nobody here can be selected for this question.` });
        }
    }

    togglePick(uuid) {
        const { multi } = this.selection;
        const picked = toggleSelection(this.state.picked, uuid, multi);
        this.setState({ picked, notice: null, chooser: multi ? this.state.chooser : null,
            offMapOpen: multi && this.state.offMapOpen }, () => this.pushSelection());
    }

    finishSelection() {
        const { onDone } = this.selection;
        const picked = this.state.picked;
        TypedTransition.from(this).goBack();
        if (onDone) onDone(picked);
    }

    describePick(uuid) {
        const subject = this.context.getService(IndividualService).findByUUID(uuid);
        return subject ? { uuid, label: subject.nameString, number: '', household: '' } : null;
    }

    pickRows(candidates) {
        const picked = new Set(this.state.picked);
        const { multi, kind } = this.selection;
        return candidates.map(candidate => {
            const on = picked.has(candidate.uuid);
            const mark = multi ? (on ? '☑' : '☐') : (on ? '◉' : '○');
            return {
                key: candidate.uuid,
                label: `${mark}  ${candidate.label}`,
                subLabel: kind === 'member' ? `#${candidate.number}${candidate.household ? ` · ${candidate.household}` : ''}` : null,
                active: on,
                onPress: () => this.togglePick(candidate.uuid),
            };
        });
    }

    renderChooser() {
        const { chooser } = this.state;
        if (!chooser) return null;
        const { kind, multi } = this.selection;
        const what = kind === 'member' ? (multi ? 'members' : 'a member') : (multi ? 'households' : 'a household');
        return this.renderPicker({
            visible: true,
            title: `#${chooser.number} — choose ${what}`,
            rows: this.pickRows(chooser.candidates),
            onClose: () => this.setState({ chooser: null }),
        });
    }

    renderOffMap() {
        const { offMapOpen, selectionIndex } = this.state;
        if (!offMapOpen || !selectionIndex) return null;
        return this.renderPicker({
            visible: true,
            title: 'Not on the map',
            rows: this.pickRows(candidatesOffMap(selectionIndex, this.structureKeyList())),
            onClose: () => this.setState({ offMapOpen: false }),
        });
    }

    renderSelectionLegend() {
        const { answerByKey, selectionIndex, legendOpen } = this.state;
        const counts = selectionCounts(answerByKey, this.structureKeyList());
        const offMap = selectionIndex ? candidatesOffMap(selectionIndex, this.structureKeyList()).length : 0;
        const chip = (key, color, label, onPress = null) => (
            <TouchableOpacity key={key} style={[styles.legendItem, styles.legendChip]} disabled={!onPress} onPress={onPress}>
                {color && <View style={[styles.swatch, { backgroundColor: color }]} />}
                <Text style={styles.legendText}>{label}</Text>
            </TouchableOpacity>
        );
        return (
            <View style={styles.legend}>
                <TouchableOpacity style={styles.legendBar} onPress={() => this.setState({ legendOpen: !legendOpen })}>
                    <Text style={styles.legendBarText}>{this.selection.title}</Text>
                    <AvniIcon name={legendOpen ? 'expand-less' : 'expand-more'} type="MaterialIcons" style={styles.legendBarIcon} />
                </TouchableOpacity>
                {legendOpen && (
                    <View style={styles.legendContent}>
                        <TouchableOpacity style={[styles.legendItem, styles.legendChip]} onPress={() => this.toggleLabels('showAllLabels')}>
                            <AvniIcon name={this.state.showAllLabels ? 'check-box' : 'check-box-outline-blank'} type="MaterialIcons" style={styles.checkbox} />
                            <Text style={styles.legendText}>House numbers</Text>
                        </TouchableOpacity>
                        {chip(SELECTED, SELECTION_COLORS[SELECTED], `${SELECTED} (${counts[SELECTED]})`)}
                        {chip(SELECTABLE, SELECTION_COLORS[SELECTABLE], `${SELECTABLE} (${counts[SELECTABLE]})`)}
                        {chip('none', STATUS_COLORS.filteredOut.fill, 'Not eligible')}
                        {offMap > 0 && chip('offMap', null, `${offMap} not on the map ›`, () => this.setState({ offMapOpen: true }))}
                    </View>
                )}
            </View>
        );
    }

    renderSelectionTray() {
        const { picked, selectionIndex } = this.state;
        const items = trayItems(selectionIndex || { byUuid: {} }, picked, uuid => this.describePick(uuid));
        const { kind } = this.selection;
        return (
            <View style={styles.tray}>
                <View style={styles.trayHeader}>
                    <Text style={styles.trayCount}>
                        {items.length === 0 ? `Tap a green house to select ${kind === 'member' ? 'its members' : 'it'}` : `${items.length} selected`}
                    </Text>
                    <TouchableOpacity style={styles.confirmBtn} onPress={() => this.finishSelection()}>
                        <Text style={styles.confirmBtnText}>Done</Text>
                        <AvniIcon name="check" type="MaterialIcons" style={styles.confirmBtnIcon} />
                    </TouchableOpacity>
                </View>
                {items.length > 0 && (
                    <ScrollView style={styles.trayList} contentContainerStyle={styles.trayListContent} nestedScrollEnabled={true}>
                        {items.map(item => (
                            <View key={item.uuid} style={styles.trayChip}>
                                <Text style={styles.trayChipText} numberOfLines={1}>
                                    {item.label}{kind === 'member' && item.number ? ` · #${item.number}` : ''}
                                </Text>
                                <TouchableOpacity onPress={() => this.togglePick(item.uuid)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                                    <AvniIcon name="close" type="MaterialIcons" style={styles.trayChipClose} />
                                </TouchableOpacity>
                            </View>
                        ))}
                    </ScrollView>
                )}
            </View>
        );
    }

    handleSearch() {
        const key = structureKey(this.state.searchText);
        if (!key) return;
        this.post({ type: 'searchStructure', key });
    }

    // Precomputed when the slum file was summarised; render and validation both read it many times.
    structureNumbers() {
        return _.get(this.state.geojson, 'numbers', []);
    }

    structureKeyList() {
        return _.get(this.state.geojson, 'keys', []);
    }

    searchSuggestions() {
        const typed = structureKey(this.state.searchText);
        if (!typed || this.state.selected === this.state.searchText) return [];
        return _(this.structureNumbers())
            .filter(number => _.startsWith(structureKey(number), typed))
            .take(20)
            .value();
    }

    pickSuggestion(number) {
        this.setState({ searchText: number }, () => this.handleSearch());
    }

    renderSuggestions() {
        const suggestions = this.searchSuggestions();
        if (_.isEmpty(suggestions)) return null;
        return (
            <ScrollView style={styles.suggestions} keyboardShouldPersistTaps="handled" nestedScrollEnabled={true}>
                {suggestions.map(number => {
                    const entry = this.state.statusMap[structureKey(number)];
                    return (
                        <TouchableOpacity key={number} style={styles.suggestionRow} onPress={() => this.pickSuggestion(number)}>
                            <Text style={styles.suggestionText}>#{number}</Text>
                            <Text style={styles.suggestionMeta}>
                                {entry ? (entry.count > 1 ? `${entry.count} households` : 'Registered') : 'Not surveyed'}
                            </Text>
                        </TouchableOpacity>
                    );
                })}
            </ScrollView>
        );
    }

    onWebViewMessage(event) {
        try {
            const data = JSON.parse(event.nativeEvent.data);
            if (data.type === 'structureSelected' && this.state.select) {
                this.onSelectionTap(data.structureId, data.search);
            } else if (data.type === 'structureSelected') {
                const selectedEntry = this.state.statusMap[structureKey(data.structureId)] || null;
                this.setState({ selected: data.structureId, selectedEntry, household: this.summarise(selectedEntry) });
            } else if (data.type === 'ready') {
                Perf.mark('map.pageReady', {sinceOpen: Date.now() - this.openedAt});
                if (this.state.select) this.pushSelection();
            } else if (data.type === 'tilesUnavailable') {
                if (!this.state.notice) this.setState({ notice: 'No internet: satellite imagery is unavailable, structures are still shown.' });
            } else if (data.type === 'loadError') {
                General.logError('MapPickerScreen', new Error(`map page could not load structures: ${data.message}`));
                alert(`Could not draw the structures of ${this.state.slumName}. Please sync and try again.`);
            } else if (data.type === 'searchNotFound') {
                if (this.state.select) this.setState({ notice: `#${this.state.searchText} is not on this map.` });
                else this.offerExtraHouse(this.state.searchText);
            }
        } catch (e) {
            // ignore malformed messages from the page
        }
    }

    // Built once per slum load; filter changes reach the page by message, a new source would reload Leaflet.
    mapHTML() {
        const { geojson, statusMap } = this.state;
        if (!this.html || this.html.geojson !== geojson || this.html.statusMap !== statusMap) {
            this.html = { geojson, statusMap, text: this.buildMapHTML() };
        }
        return this.html.text;
    }

    buildMapHTML() {
        const { geojson, center, statusMap, avniUuid } = this.state;
        const geojsonUrl = `file://${GisSyncService.slumFilePath(avniUuid)}`;
        return `<!DOCTYPE html>
<html>
<head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0">
    <link rel="stylesheet" href="leaflet/leaflet.css" onerror="this.href='https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'"/>
    <script src="leaflet/leaflet.js"></script>
    <style>
        * { margin:0; padding:0; box-sizing:border-box; }
        html, body, #map { width:100%; height:100%; }
        .leaflet-container { background:#2b2b2b; }
        .structure-label {
            background:transparent!important; border:none!important;
            box-shadow:none!important; font-size:9px; font-weight:bold;
            color:#fff; text-shadow:0 0 3px #000,0 0 3px #000;
            white-space:nowrap; pointer-events:none;
        }
    </style>
</head>
<body>
<div id="map"></div>
<script>
function main() {
    // All colours come from src/gis/colorCoding.js — nothing is hardcoded here.
    var STATUS_COLORS = ${JSON.stringify(STATUS_COLORS)};
    var ANSWER_STYLE = ${JSON.stringify(ANSWER_STYLE)};
    var statusMap = ${JSON.stringify(statusMap)};
    var answerByKey = {};
    var answerColors = {};
    var hiddenAnswers = {};   // legend rows the worker unticked under a filter
    var hiddenStatuses = {};  // ...and in the survey-status view
    var filterActive = false;

    var map = L.map('map').setView([${center.lat}, ${center.lng}], 17);

    // Duplicates are drawn with a striped fill: an SVG <pattern> in the renderer, used through fillColor.
    var renderer = L.svg().addTo(map);
    var STRIPE_COLORS = ${JSON.stringify(DUPLICATE_STRIPES)};
    (function addStripes() {
        var svgNS = 'http://www.w3.org/2000/svg';
        var defs = document.createElementNS(svgNS, 'defs');
        var pattern = document.createElementNS(svgNS, 'pattern');
        pattern.setAttribute('id', 'duplicateStripes');
        pattern.setAttribute('patternUnits', 'userSpaceOnUse');
        pattern.setAttribute('patternTransform', 'rotate(45)');
        pattern.setAttribute('width', String(4 * STRIPE_COLORS.length));
        pattern.setAttribute('height', '8');
        STRIPE_COLORS.forEach(function(color, i) {
            var rect = document.createElementNS(svgNS, 'rect');
            rect.setAttribute('x', String(4 * i)); rect.setAttribute('y', '0');
            rect.setAttribute('width', '4'); rect.setAttribute('height', '8');
            rect.setAttribute('fill', color);
            pattern.appendChild(rect);
        });
        defs.appendChild(pattern);
        renderer._container.appendChild(defs);
    })();
    var tiles = L.tileLayer('https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', {
        attribution:'Google Satellite', maxZoom:22
    }).addTo(map);
    var tilesFailed = false;
    tiles.on('tileerror', function() {  // offline: imagery is missing but the structures still draw
        if (tilesFailed) return;
        tilesFailed = true;
        window.ReactNativeWebView.postMessage(JSON.stringify({type:'tilesUnavailable'}));
    });
    tiles.on('load', function() { tilesFailed = false; });

    var boundary = ${JSON.stringify(geojson.boundary || null)};
    if (boundary) {
        var BOUNDARY_STYLE = ${JSON.stringify(BOUNDARY_STYLE)};
        var boundaryLayer = L.geoJSON(boundary, {
            interactive: false,
            style: {color: BOUNDARY_STYLE.stroke, weight: BOUNDARY_STYLE.weight, dashArray: BOUNDARY_STYLE.dashArray, fill: false}
        }).addTo(map);
        map.fitBounds(boundaryLayer.getBounds(), {padding: [12, 12], maxZoom: 19});
    }

    var geojson = null;  // loaded from the slum file below; keeps the file out of the RN bridge and heap
    var selectedLayer = null;
    var layerIndex = {};
    var labelLayers = [];

    // Same implementation as the React Native side (src/gis/structureNumber.js).
    ${STRUCTURE_KEY_SOURCE}

    function statusStyle(entry) {
        var fill = entry === STATUS_COLORS.duplicate ? 'url(#duplicateStripes)' : entry.fill;
        return {fillColor: fill, fillOpacity: entry.fillOpacity, color: entry.stroke, weight: entry.weight};
    }

    function statusOf(key) {
        var entry = statusMap[key];
        return !entry ? 'notSurveyed' : entry.status === '${STATUS.duplicate}' ? 'duplicate' : 'registered';
    }

    function getStyle(structureId, isSelected, isSearch) {
        var key = structureKey(structureId);
        if (isSearch)   return statusStyle(STATUS_COLORS.searchHit);
        if (isSelected) return statusStyle(STATUS_COLORS.selected);
        if (filterActive) {
            var answer = answerByKey[key];
            if (answer && answerColors[answer] && !hiddenAnswers[answer]) {
                return {fillColor: answerColors[answer], fillOpacity: ANSWER_STYLE.fillOpacity, color: ANSWER_STYLE.stroke, weight: ANSWER_STYLE.weight};
            }
            return statusStyle(statusMap[key] ? STATUS_COLORS.noData : STATUS_COLORS.filteredOut);
        }
        var status = statusOf(key);
        if (hiddenStatuses[status]) return statusStyle(STATUS_COLORS.filteredOut);
        return statusStyle(STATUS_COLORS[status]);
    }

    // Canvas draws thousands of footprints cheaply; only the striped duplicates need the SVG renderer.
    var canvas = L.canvas();
    function isDuplicate(feature) {
        var entry = statusMap[structureKey(feature.properties.s)];
        return !!entry && entry.status === '${STATUS.duplicate}';
    }
    function addStructures(data) {
        geojson = data;
        L.geoJSON(geojson, {
            renderer: canvas,
            filter: function(f) { return !isDuplicate(f); },
            style: function(f) { return getStyle(f.properties.s, false, false); },
            onEachFeature: onEachStructure
        }).addTo(map);
        L.geoJSON(geojson, {
            renderer: renderer,
            filter: isDuplicate,
            style: function(f) { return getStyle(f.properties.s, false, false); },
            onEachFeature: onEachStructure
        }).addTo(map);
        if (filterActive) refreshAll();
        updateLabels();
        window.ReactNativeWebView.postMessage(JSON.stringify({type:'ready'}));
    }

    var request = new XMLHttpRequest();
    request.open('GET', ${JSON.stringify(geojsonUrl)});
    request.onload = function() {
        try { addStructures(JSON.parse(request.responseText)); }
        catch (e) { window.ReactNativeWebView.postMessage(JSON.stringify({type:'loadError', message: String(e)})); }
    };
    request.onerror = function() { window.ReactNativeWebView.postMessage(JSON.stringify({type:'loadError', message: 'cannot read slum file'})); };
    request.send();

    function onEachStructure(feature, layer) {
        var sid = String(feature.properties.s).trim();
        layerIndex[structureKey(sid)] = layer;
        layer.on('click', function() {
            if (selectedLayer) {
                selectedLayer.setStyle(getStyle(selectedLayer.feature.properties.s, false, false));
            }
            layer.setStyle(getStyle(sid, true, false));
            layer.bringToFront();
            selectedLayer = layer;
            window.ReactNativeWebView.postMessage(JSON.stringify({
                type:'structureSelected', structureId:feature.properties.s
            }));
        });
    }

    var showLabels = false;
    var showAllLabels = false;
    function updateLabels() {
        labelLayers.forEach(function(l){ map.removeLayer(l); });
        labelLayers = [];
        if ((!showLabels && !showAllLabels) || !geojson) return;
        var view = map.getBounds();
        geojson.features.forEach(function(feature) {
            var key = structureKey(String(feature.properties.s).trim());
            var layer = layerIndex[key];
            if (!layer) return;
            if (!showAllLabels && (filterActive ? (!answerByKey[key] || hiddenAnswers[answerByKey[key]]) : hiddenStatuses[statusOf(key)])) return;
            var c = layer.getBounds().getCenter();
            if (!view.contains(c)) return;
            var lbl = L.marker(c, {
                icon: L.divIcon({
                    className:'structure-label',
                    html: String(feature.properties.s),
                    iconSize:[40,12], iconAnchor:[20,6]
                }),
                interactive:false
            });
            lbl.addTo(map);
            labelLayers.push(lbl);
        });
    }

    map.on('moveend', updateLabels);

    function clearSelection() {
        if (!selectedLayer) return;
        selectedLayer.setStyle(getStyle(selectedLayer.feature.properties.s, false, false));
        selectedLayer = null;
    }

    function refreshAll() {
        if (!geojson) return;
        geojson.features.forEach(function(feature) {
            var sid = String(feature.properties.s).trim();
            var layer = layerIndex[structureKey(sid)];
            if (!layer) return;
            var isSel = selectedLayer &&
                String(selectedLayer.feature.properties.s) === String(feature.properties.s);
            if (!isSel) layer.setStyle(getStyle(sid, false, false));
        });
    }

    function handleMessage(e) {
        try {
            var data = JSON.parse(e.data);
            if (data.type === 'searchStructure') {
                var found = layerIndex[structureKey(data.key)] || null;
                if (found) {
                    if (selectedLayer) {
                        selectedLayer.setStyle(getStyle(selectedLayer.feature.properties.s, false, false));
                    }
                    found.setStyle(getStyle(found.feature.properties.s, false, true));
                    found.bringToFront();
                    selectedLayer = found;
                    map.fitBounds(found.getBounds(), {maxZoom:20, animate:true});
                    window.ReactNativeWebView.postMessage(JSON.stringify({
                        type:'structureSelected', structureId:found.feature.properties.s, search:true
                    }));
                } else {
                    window.ReactNativeWebView.postMessage(JSON.stringify({type:'searchNotFound'}));
                }
            }
            if (data.type === 'showLabels') {
                showLabels = data.show;
                showAllLabels = data.all;
                updateLabels();
            }
            if (data.type === 'updateStatus') {
                statusMap = data.statusMap;
                refreshAll();
                updateLabels();
            }
            if (data.type === 'clearSelection') clearSelection();
            if (data.type === 'hideStatuses') {
                hiddenStatuses = {};
                data.hiddenStatuses.forEach(function(status) { hiddenStatuses[status] = true; });
                refreshAll();
                updateLabels();
            }
            if (data.type === 'updateFilter') {
                answerByKey = data.answerByKey;
                answerColors = data.answerColors;
                hiddenAnswers = {};
                (data.hiddenAnswers || []).forEach(function(label) { hiddenAnswers[label] = true; });
                filterActive = !!data.force || Object.keys(answerByKey).length > 0;
                refreshAll();
                updateLabels();
            }
        } catch(err) {}
    }
    document.addEventListener('message', handleMessage);
    window.addEventListener('message', handleMessage);
}

// Leaflet ships in the APK; an APK without it falls back to the CDN, and with no network at all RN is told.
if (window.L) {
    main();
} else {
    var leaflet = document.createElement('script');
    leaflet.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    leaflet.onload = main;
    leaflet.onerror = function() { window.ReactNativeWebView.postMessage(JSON.stringify({type:'loadError', message:'Leaflet is not available'})); };
    document.head.appendChild(leaflet);
}
</script>
</body>
</html>`;
    }

    // Rebuilt only when the slum file or what is registered changes; several renders read it.
    extrasNotOnMap() {
        const { statusMap, geojson } = this.state;
        if (this._extrasFor !== statusMap || this._extrasGeojson !== geojson) {
            this._extrasFor = statusMap;
            this._extrasGeojson = geojson;
            this._extras = extraHouseholds(statusMap, this.structureKeyList());
        }
        return this._extras;
    }

    // A number the latest sync does not cover can only be an extra household.
    offerExtraHouse(number) {
        const key = structureKey(number);
        if (!key) return;
        Alert.alert(`#${key} is not on the map`,
            'It is not among the structures from the latest sync. Register it as an extra house?',
            [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Register', onPress: () => this.setState({ extraPromptOpen: true, extraNumber: key, extraError: null }) },
            ]);
    }

    addExtraHouse() {
        const result = validateExtraHouse(this.state.extraNumber, this.state.statusMap, this.structureKeyList());
        if (!result.ok) {
            this.setState({ extraError: EXTRA_MESSAGES[result.reason] });
            return;
        }
        this.setState({ extraPromptOpen: false, extraNumber: '', extraError: null });
        require('../utility/CHSNavigator').default.invokeMapPickerCallback(result.key, null, this.state.avniUuid, true);
    }

    renderExtraMenu() {
        const extras = this.state.extraMenuOpen ? this.extrasNotOnMap() : [];
        return this.renderPicker({
            visible: this.state.extraMenuOpen,
            title: 'Houses not on the map',
            onClose: () => this.setState({ extraMenuOpen: false }),
            rows: [
                {
                    key: 'add', label: 'Register extra house',
                    subLabel: 'For a household whose number has no structure drawn',
                    onPress: () => this.setState({ extraMenuOpen: false, extraPromptOpen: true, extraNumber: '', extraError: null }),
                },
                {
                    key: 'list', label: `Extra households (${extras.length})`,
                    subLabel: extras.length ? 'Registered but not drawn on the map' : 'None registered yet',
                    onPress: () => this.setState({ extraMenuOpen: false, extraListOpen: extras.length > 0 }),
                },
            ],
        });
    }

    renderExtraList() {
        if (!this.state.extraListOpen) return null;
        const individualService = this.context.getService(IndividualService);
        const rows = _.flatMap(this.extrasNotOnMap(), entry => entry.uuids.map(uuid => {
            const subject = individualService.findByUUID(uuid);
            return {
                key: uuid,
                label: `#${entry.key} — ${subject ? subject.nameString : uuid}`,
                subLabel: subject && subject.registrationDate ? `Registered ${General.formatDate(subject.registrationDate)}` : null,
                onPress: () => {
                    this.setState({ extraListOpen: false });
                    require('../utility/CHSNavigator').default.navigateToIndividualRegistrationDetails(this, uuid, null);
                },
            };
        }));
        return this.renderPicker({
            visible: true, title: 'Households not on the map', rows,
            onClose: () => this.setState({ extraListOpen: false }),
        });
    }

    renderExtraPrompt() {
        if (!this.state.extraPromptOpen) return null;
        const close = () => this.setState({ extraPromptOpen: false, extraError: null });
        return (
            <Modal transparent animationType="fade" onRequestClose={close}>
                <View style={styles.pickerBackdrop}>
                    <View style={styles.promptSheet}>
                        <Text style={styles.pickerTitle}>Register a house that is not on the map</Text>
                        <TextInput
                            style={styles.promptInput}
                            placeholder="House number"
                            placeholderTextColor={Colors.SecondaryText}
                            value={this.state.extraNumber}
                            onChangeText={extraNumber => this.setState({ extraNumber, extraError: null })}
                            autoCapitalize="characters"
                            autoFocus={true}
                            onSubmitEditing={() => this.addExtraHouse()}
                        />
                        {this.state.extraError ? <Text style={styles.promptError}>{this.state.extraError}</Text> : null}
                        <View style={styles.promptActions}>
                            <TouchableOpacity onPress={close}><Text style={styles.promptCancel}>Cancel</Text></TouchableOpacity>
                            <TouchableOpacity onPress={() => this.addExtraHouse()}><Text style={styles.promptOk}>Register</Text></TouchableOpacity>
                        </View>
                    </View>
                </View>
            </Modal>
        );
    }

    renderPicker({ visible, title, rows, onClose }) {
        if (!visible) return null;
        return (
            <Modal transparent animationType="fade" onRequestClose={onClose}>
                <TouchableOpacity style={styles.pickerBackdrop} activeOpacity={1} onPress={onClose}>
                    <View style={styles.pickerSheet}>
                        <Text style={styles.pickerTitle}>{title}</Text>
                        <ScrollView>
                            {rows.map(row => (
                                <TouchableOpacity key={row.key} style={styles.pickerRow} onPress={row.onPress}>
                                    <Text style={[styles.pickerText, row.active && styles.pickerTextActive]}>{row.label}</Text>
                                    {row.subLabel ? <Text style={styles.pickerSubText}>{row.subLabel}</Text> : null}
                                </TouchableOpacity>
                            ))}
                        </ScrollView>
                    </View>
                </TouchableOpacity>
            </Modal>
        );
    }

    // Several households are registered on the tapped structure: let the worker choose which to open.
    renderDuplicatePicker() {
        const { duplicatePickerOpen, selectedEntry, selected } = this.state;
        if (!duplicatePickerOpen || !selectedEntry) return null;
        const individualService = this.context.getService(IndividualService);
        const rows = selectedEntry.uuids.map((uuid, i) => {
            const subject = individualService.findByUUID(uuid);
            const registered = subject && subject.registrationDate ? General.formatDate(subject.registrationDate) : '';
            return {
                key: uuid,
                label: `${i + 1}. ${subject ? subject.nameString : uuid}`,
                subLabel: registered ? `Registered ${registered}` : null,
                onPress: () => { this.setState({ duplicatePickerOpen: false }); this.handleConfirm(uuid); },
            };
        });
        return this.renderPicker({
            visible: true,
            title: `#${selected} — ${selectedEntry.count} households registered`,
            onClose: () => this.setState({ duplicatePickerOpen: false }),
            rows,
        });
    }

    renderControls() {
        const { slums, avniUuid, slumPickerOpen, filters, activeFilter, filterOpen, noStructures,
            customDefinitions, dateWindowId, datePickerOpen } = this.state;
        const dateFilter = this.activeFilterEntry();
        const datesApply = !noStructures && dateFilter && dateFilter.hasDates && !_.isEmpty(_.get(customDefinitions, 'datePresets'));
        if (noStructures && slums.length <= 1) return null;
        if (this.state.select && slums.length <= 1) return null;
        const extras = noStructures ? 0 : this.extrasNotOnMap().length;
        const { filtersBuilt } = this.state;
        // In the order, under the names and beneath the headings the GIS server's menu gives them.
        const filterItems = dropdownItems(filters, { label: 'Survey status', value: STATUS_FILTER });
        const dropdown = (props) => (
            <DropDownPicker
                listMode="MODAL" modalProps={{ animationType: 'fade' }} modalContentContainerStyle={styles.dropdownModal}
                setValue={_.noop} arrowIconStyle={styles.dropdownArrow}
                style={styles.dropdown} textStyle={styles.dropdownText} dropDownContainerStyle={styles.dropdownList}
                {...props}
            />
        );
        return (
            <View style={styles.controls}>
                {slums.length > 1 && (
                    <View style={styles.control}>
                        {dropdown({
                            items: slums.map(slum => ({ label: slum.name, value: slum.uuid })), value: avniUuid, open: slumPickerOpen,
                            setOpen: open => this.setState({ slumPickerOpen: open, filterOpen: false }),
                            onSelectItem: item => this.switchSlum(_.find(slums, { uuid: item.value })),
                            modalTitle: 'Slum', searchable: slums.length > 8, searchPlaceholder: 'Search slum',
                        })}
                    </View>
                )}
                {!noStructures && !this.state.select && (
                    <View style={styles.control}>
                        {dropdown({
                            items: filterItems, value: activeFilter || STATUS_FILTER, open: filterOpen, searchable: true,
                            // A heading is a row that cannot be picked; without headings every row can.
                            categorySelectable: !hasHeadings(filters),
                            setOpen: open => {
                                // Nothing worth opening until the list exists: tapping prepares it
                                // behind the overlay rather than showing a dropdown with one dead row.
                                if (open && !filtersBuilt) {
                                    this.buildFiltersOnDemand();
                                    return;
                                }
                                this.setState({ filterOpen: open, slumPickerOpen: false });
                            },
                            onSelectItem: item => this.selectFilter(_.find(filters, { key: item.value }) || null),
                            modalTitle: 'Colour houses by', searchPlaceholder: 'Search filter',
                        })}
                    </View>
                )}
                {datesApply && !this.state.select && (
                    <View style={styles.control}>
                        {dropdown({
                            items: windowChoices(customDefinitions.datePresets).map(({ id, label }) => ({ label, value: id })),
                            value: dateWindowId, open: datePickerOpen,
                            setOpen: open => this.setState({ datePickerOpen: open, filterOpen: false, slumPickerOpen: false }),
                            onSelectItem: item => this.selectDateWindow(item.value),
                            modalTitle: 'Dates', searchable: false,
                        })}
                    </View>
                )}
                {!noStructures && !this.state.select && (
                    <TouchableOpacity style={styles.extraButton} onPress={() => this.setState({ extraMenuOpen: true })}>
                        <AvniIcon name="home-plus-outline" type="MaterialCommunityIcons" style={styles.extraIcon} />
                        {extras > 0 && (
                            <View style={styles.extraBadge}>
                                <Text style={styles.extraBadgeText}>{extras > 99 ? '99+' : extras}</Text>
                            </View>
                        )}
                    </TouchableOpacity>
                )}
            </View>
        );
    }

    // Derived from what the active filter actually computed (answerColors) or the status set, with
    // one count per category. Rebuilt only when the map, the filter or what is registered changes:
    // counting walks every structure, and render does not.
    legendRows() {
        const { activeFilter, answerColors, answerByKey, statusMap, geojson, memberCounts } = this.state;
        const signature = [activeFilter, answerColors, answerByKey, statusMap, geojson, memberCounts];
        if (!this._legendFor || _.some(signature, (value, i) => this._legendFor[i] !== value)) {
            this._legendFor = signature;
            const keysOnMap = this.structureKeyList();
            this._legendRows = activeFilter
                ? answerLegend(answerColors, answerCounts(answerByKey, statusMap, keysOnMap), memberCounts)
                : statusLegend({ counts: statusCounts(statusMap, keysOnMap) });
        }
        return this._legendRows;
    }

    renderLegend() {
        const { activeFilter, legendOpen } = this.state;
        const rows = this.legendRows();
        const categories = _.filter(rows, row => _.isNumber(row.count)).length;
        return (
            <View style={styles.legend}>
                <TouchableOpacity style={styles.legendBar} onPress={() => this.setState({ legendOpen: !legendOpen })}>
                    <Text style={styles.legendBarText}>Legend · {categories} {categories === 1 ? 'category' : 'categories'}</Text>
                    <AvniIcon name={legendOpen ? 'expand-less' : 'expand-more'} type="MaterialIcons" style={styles.legendBarIcon} />
                </TouchableOpacity>
                {legendOpen && (
                    <ScrollView showsVerticalScrollIndicator={true} style={styles.legendScroll} contentContainerStyle={styles.legendContent}>
                        <TouchableOpacity style={[styles.legendItem, styles.legendChip]} onPress={() => this.toggleLabels('showAllLabels')}>
                            <AvniIcon name={this.state.showAllLabels ? 'check-box' : 'check-box-outline-blank'} type="MaterialIcons" style={styles.checkbox} />
                            <Text style={styles.legendText}>All house numbers</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={[styles.legendItem, styles.legendChip]} onPress={() => this.toggleLabels('showLabels')}>
                            <AvniIcon name={this.state.showLabels ? 'check-box' : 'check-box-outline-blank'} type="MaterialIcons" style={styles.checkbox} />
                            <Text style={styles.legendText}>Filter house numbers</Text>
                        </TouchableOpacity>
                        {rows.map(row => {
                            const toggles = activeFilter ? !_.includes(UNTOGGLABLE_FILTER_ROWS, row.key) : _.includes(TOGGLABLE_STATUSES, row.key);
                            const hidden = toggles && _.includes(activeFilter ? this.state.hiddenAnswers : this.state.hiddenStatuses, row.key);
                            return (
                                <TouchableOpacity key={row.key} style={[styles.legendItem, styles.legendChip]} disabled={!toggles} onPress={() => this.toggleLegendRow(row.key)}>
                                    <View style={[styles.swatch, hidden && styles.swatchHidden]}>
                                        <View style={[StyleSheet.absoluteFill, styles.swatchFill, !row.stripes && { backgroundColor: row.color }]}>
                                            {row.stripes && row.stripes.map((c, i) => <View key={i} style={{ flex: 1, backgroundColor: c }} />)}
                                        </View>
                                        {toggles && !hidden && <AvniIcon name="check" type="MaterialIcons" style={styles.swatchTick} />}
                                    </View>
                                    <Text style={[styles.legendText, hidden && styles.legendTextHidden]}>
                                        {row.label}{_.isNumber(row.count) ? ` (${legendCountText(row)})` : ''}
                                    </Text>
                                </TouchableOpacity>
                            );
                        })}
                    </ScrollView>
                )}
            </View>
        );
    }

    renderHouseholdCard() {
        const { household } = this.state;
        if (!household) return null;
        return (
            <View style={styles.householdCard}>
                <View style={styles.panelHeader}>
                    <Text style={styles.householdName}>{household.name || 'Household'} · #{household.number}</Text>
                    {this.renderClose()}
                </View>
                {household.registeredOn && <Text style={styles.householdMeta}>Registered {household.registeredOn}</Text>}
                {household.answers.slice(0, 4).map(({ label, value }, i) => (
                    <Text key={label} style={i === 0 ? styles.householdHeadline : styles.householdAnswer} numberOfLines={1}>
                        {label}: <Text style={styles.householdValue}>{value}</Text>
                    </Text>
                ))}
            </View>
        );
    }

    renderClose() {
        return (
            <TouchableOpacity onPress={() => this.clearSelection()} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                <AvniIcon name="close" type="MaterialIcons" style={styles.closeIcon} />
            </TouchableOpacity>
        );
    }

    renderBottomBar() {
        const { selected, selectedEntry, browse } = this.state;
        if (!selected) {
            return (
                <View style={styles.hintBar}>
                    <Text style={styles.hintText}>Tap a structure on the map to {browse ? 'see who lives there' : 'select it'}</Text>
                </View>
            );
        }
        const isDuplicate = selectedEntry && selectedEntry.count > 1;
        const label = isDuplicate ? `${selectedEntry.count} households registered here`
            : selectedEntry ? 'Already registered' : browse ? 'Nobody registered here' : 'Selected structure';
        const button = isDuplicate ? 'View households' : selectedEntry ? 'View household' : browse ? 'Register here' : 'Use this';
        const icon = selectedEntry ? 'open-in-new' : 'add';
        return (
            <View style={styles.confirmBar}>
                {!this.state.household && this.renderClose()}
                <View style={styles.confirmInfo}>
                    <Text style={styles.confirmLabel}>{label}</Text>
                    <Text style={styles.confirmId}>#{selected}</Text>
                </View>
                <TouchableOpacity
                    style={[styles.confirmBtn, selectedEntry && styles.confirmBtnExisting, isDuplicate && styles.confirmBtnDuplicate]}
                    onPress={() => this.onConfirmPressed()}>
                    <Text style={styles.confirmBtnText}>{button}</Text>
                    <AvniIcon name={icon} type="MaterialIcons" style={styles.confirmBtnIcon} />
                </TouchableOpacity>
            </View>
        );
    }

    render() {
        const { loading, filterLoading, geojson, center, searchText, slumName, notice, noStructures } = this.state;

        if (loading) {
            // A header and a working back arrow: a worker who opened the wrong slum should not have
            // to wait out the load to leave it.
            return (
                <FullScreenLoader title={slumName} onBack={() => this.goBack()}
                    message={this.I18n.t(this.state.loadingStage || 'mapReadingSlum')}/>
            );
        }

        if (noStructures && this.state.select) {
            return (
                <CHSContainer style={styles.container}>
                    <AppHeader title={slumName || 'Slum map'} func={() => this.goBack()} hideIcon={true} />
                    {this.renderControls()}
                    {this.renderChooser()}
                    <Text style={styles.noMapText}>{this.state.noStructuresMessage}</Text>
                    <ScrollView style={styles.mapContainerLight}>
                        {this.pickRows(this.state.selectionIndex ? candidatesOffMap(this.state.selectionIndex, []) : []).map(row => (
                            <TouchableOpacity key={row.key} style={styles.pickerRow} onPress={row.onPress}>
                                <Text style={[styles.pickerText, row.active && styles.pickerTextActive]}>{row.label}</Text>
                                {row.subLabel ? <Text style={styles.pickerSubText}>{row.subLabel}</Text> : null}
                            </TouchableOpacity>
                        ))}
                    </ScrollView>
                    {this.renderSelectionTray()}
                </CHSContainer>
            );
        }

        if (noStructures) {
            return (
                <CHSContainer style={styles.container}>
                    <AppHeader title={slumName || 'Slum map'} func={() => this.goBack()} hideIcon={true} />
                    {this.renderExtraPrompt()}
                    {this.renderControls()}
                    <NoStructures
                        message={this.state.noStructuresMessage}
                        recent={this.state.recent}
                        onRegister={() => this.setState({ extraPromptOpen: true, extraNumber: '', extraError: null })}
                        onOpenHousehold={uuid => require('../utility/CHSNavigator').default.navigateToIndividualRegistrationDetails(this, uuid, null)}
                    />
                </CHSContainer>
            );
        }

        return (
            <CHSContainer style={styles.container}>
                <AppHeader title={slumName || 'Slum map'} func={() => this.goBack()} hideIcon={true} />
                {notice && (
                    <TouchableOpacity style={styles.notice} onPress={() => this.setState({ notice: null })}>
                        <Text style={styles.noticeText}>{notice}</Text>
                        <AvniIcon name="close" type="MaterialIcons" style={styles.noticeClose} />
                    </TouchableOpacity>
                )}

                {this.state.select ? this.renderChooser() : this.renderDuplicatePicker()}
                {this.state.select ? this.renderOffMap() : this.renderExtraMenu()}
                {!this.state.select && this.renderExtraList()}
                {!this.state.select && this.renderExtraPrompt()}

                <View style={styles.searchBar}>
                    <AvniIcon name="search" type="MaterialIcons" style={styles.searchIcon} />
                    <TextInput
                        style={styles.searchInput}
                        placeholder="Search structure no. (e.g. 1 or 0001)"
                        placeholderTextColor={Colors.SecondaryText}
                        value={searchText}
                        onChangeText={(text) => this.setState({ searchText: text })}
                        autoCapitalize="characters"
                        returnKeyType="search"
                        onSubmitEditing={() => this.handleSearch()}
                    />
                    {!!searchText && (
                        <TouchableOpacity onPress={() => this.setState({ searchText: '' })}>
                            <AvniIcon name="close" type="MaterialIcons" style={styles.searchIcon} />
                        </TouchableOpacity>
                    )}
                </View>

                {this.renderSuggestions()}
                {this.renderControls()}
                {this.state.select ? this.renderSelectionLegend() : this.renderLegend()}

                <View style={styles.mapContainer}>
                    {geojson && center && (
                        <WebView
                            ref={this.webViewRef}
                            style={styles.map}
                            source={{ html: this.mapHTML(), baseUrl: 'file:///android_asset/' }}
                            onMessage={(event) => this.onWebViewMessage(event)}
                            javaScriptEnabled={true}
                            domStorageEnabled={true}
                            allowFileAccess={true}
                            allowFileAccessFromFileURLs={true}
                            allowUniversalAccessFromFileURLs={true}
                            originWhitelist={['*']}
                        />
                    )}
                    {(filterLoading || this.state.filtersBuilding) && (
                        <View style={styles.filterLoadingOverlay}>
                            <View style={styles.filterLoadingBox}>
                                <ActivityIndicator size="large" color={Colors.AccentColor} />
                                <Text style={styles.filterLoadingText}>
                                    {this.I18n.t(this.state.filtersBuilding ? 'mapPreparingFilters' : 'mapApplyingFilter')}
                                </Text>
                            </View>
                        </View>
                    )}
                </View>

                {!this.state.select && this.renderHouseholdCard()}
                {this.state.select ? this.renderSelectionTray() : this.renderBottomBar()}
            </CHSContainer>
        );
    }
}

const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: Colors.cardBackgroundColor },
    notice: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FFF8E1', paddingHorizontal: 16, paddingVertical: 10, gap: 8 },
    noticeText: { flex: 1, fontSize: 13, color: Colors.DefaultPrimaryColor },
    noticeClose: { fontSize: 18, color: Colors.SecondaryText },
    searchBar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: Colors.cardBackgroundColor, borderBottomWidth: 1, borderBottomColor: Colors.InputBorderNormal },
    searchIcon: { fontSize: 22, color: Colors.SecondaryText },
    searchInput: { flex: 1, height: 36, fontSize: 14, color: Colors.DefaultPrimaryColor },
    controls: { flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: Colors.cardBackgroundColor, zIndex: 3000 },
    control: { flex: 1 },
    dropdown: { minHeight: 36, borderColor: Colors.InputBorderNormal, borderRadius: 4, backgroundColor: Colors.cardBackgroundColor },
    dropdownText: { fontSize: 13, color: Colors.DefaultPrimaryColor },
    dropdownList: { borderColor: Colors.InputBorderNormal, backgroundColor: Colors.cardBackgroundColor, elevation: 8, maxHeight: 240 },
    dropdownModal: { backgroundColor: Colors.cardBackgroundColor },
    suggestions: { flexGrow: 0, maxHeight: 180, backgroundColor: Colors.cardBackgroundColor, borderBottomWidth: 1, borderBottomColor: Colors.InputBorderNormal },
    suggestionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: Colors.InputBorderNormal },
    suggestionText: { fontSize: 15, color: Colors.DefaultPrimaryColor },
    suggestionMeta: { fontSize: 12, color: Colors.SecondaryText },
    dropdownArrow: { tintColor: Colors.DefaultPrimaryColor },
    legend: { backgroundColor: Colors.cardBackgroundColor, borderBottomWidth: 1, borderBottomColor: Colors.InputBorderNormal },
    legendBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, paddingVertical: 4 },
    legendBarText: { fontSize: 12, color: Colors.SecondaryText },
    legendBarIcon: { fontSize: 20, color: Colors.SecondaryText },
    legendScroll: { flexGrow: 0, maxHeight: 112 },  // + the 28px bar = the 140 the legend took before
    legendContent: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', paddingHorizontal: 12, paddingTop: 2, paddingBottom: 8, gap: 8 },
    legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    legendChip: { alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 16, borderWidth: 1, borderColor: Colors.InputBorderNormal, backgroundColor: Colors.GreyContentBackground },
    swatch: { width: 18, height: 18, borderRadius: 3, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
    swatchFill: { flexDirection: 'row' },
    swatchHidden: { opacity: 0.3 },
    swatchTick: { fontSize: 15, color: Colors.TextOnPrimaryColor, textShadowColor: 'rgba(0,0,0,0.7)', textShadowRadius: 2 },
    legendText: { fontSize: 11, color: Colors.DetailsTextColor },
    legendTextHidden: { color: Colors.SecondaryText, textDecorationLine: 'line-through' },
    checkbox: { fontSize: 18, color: Colors.AccentColor },
    panelHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    closeIcon: { fontSize: 22, color: Colors.SecondaryText },
    confirmInfo: { flex: 1, marginLeft: 12 },
    mapContainer: { flex: 1, backgroundColor: Colors.BlackBackground },
    map: { flex: 1 },
    filterLoadingOverlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', alignItems: 'center' },
    filterLoadingBox: { backgroundColor: Colors.cardBackgroundColor, borderRadius: 12, padding: 24, alignItems: 'center', gap: 12 },
    filterLoadingText: { fontSize: 15, color: Colors.DefaultPrimaryColor, marginTop: 8 },
    householdCard: { backgroundColor: Colors.cardBackgroundColor, borderTopWidth: 1, borderColor: Colors.InputBorderNormal, paddingHorizontal: 16, paddingVertical: 8 },
    householdName: { fontSize: 15, fontWeight: '500', color: Colors.DefaultPrimaryColor },
    householdMeta: { fontSize: 12, color: Colors.SecondaryText, marginBottom: 2 },
    householdHeadline: { fontSize: 14, color: Colors.DefaultPrimaryColor, marginBottom: 2 },
    householdAnswer: { fontSize: 13, color: Colors.DetailsTextColor },
    householdValue: { color: Colors.DefaultPrimaryColor, fontWeight: '500' },
    confirmBar: { backgroundColor: Colors.cardBackgroundColor, padding: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderTopWidth: 1, borderTopColor: Colors.InputBorderNormal },
    confirmLabel: { fontSize: 12, color: Colors.SecondaryText },
    confirmId: { fontSize: 18, fontWeight: '500', color: Colors.AccentColor },
    confirmBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: Colors.ActionButtonColor, paddingHorizontal: 20, paddingVertical: 10, borderRadius: 4, elevation: 2 },
    confirmBtnExisting: { backgroundColor: STATUS_COLORS.registered.fill },
    confirmBtnDuplicate: { backgroundColor: STATUS_COLORS.duplicate.fill },
    confirmBtnText: { color: Colors.TextOnPrimaryColor, fontWeight: '500', fontSize: 15 },
    confirmBtnIcon: { color: Colors.TextOnPrimaryColor, fontSize: 18 },
    hintBar: { backgroundColor: Colors.cardBackgroundColor, padding: 16, alignItems: 'center', borderTopWidth: 1, borderTopColor: Colors.InputBorderNormal },
    hintText: { color: Colors.SecondaryText, fontSize: 14 },
    pickerBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: 24 },
    extraButton: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
    extraIcon: { fontSize: 24, color: Colors.AccentColor },
    extraBadge: { position: 'absolute', top: 0, right: 0, minWidth: 16, height: 16, paddingHorizontal: 3, borderRadius: 8, backgroundColor: Colors.ValidationError, alignItems: 'center', justifyContent: 'center' },
    extraBadgeText: { fontSize: 10, fontWeight: 'bold', color: Colors.TextOnPrimaryColor },
    promptSheet: { backgroundColor: Colors.cardBackgroundColor, borderRadius: 8, padding: 16, marginHorizontal: 24 },
    promptInput: { borderBottomWidth: 1, borderBottomColor: Colors.InputBorderNormal, fontSize: 16, color: Colors.DefaultPrimaryColor, paddingVertical: 6 },
    promptError: { color: Colors.ValidationError, fontSize: 12, marginTop: 8 },
    promptActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 24, marginTop: 16 },
    promptCancel: { fontSize: 14, color: Colors.SecondaryText },
    promptOk: { fontSize: 14, color: Colors.AccentColor, fontWeight: 'bold' },
    pickerSheet: { backgroundColor: Colors.cardBackgroundColor, borderRadius: 8, maxHeight: '70%', paddingVertical: 8 },
    pickerTitle: { fontSize: 16, fontWeight: '600', color: Colors.DefaultPrimaryColor, paddingHorizontal: 16, paddingVertical: 8 },
    pickerRow: { paddingHorizontal: 16, paddingVertical: 14, borderTopWidth: 1, borderTopColor: Colors.InputBorderNormal },
    pickerText: { fontSize: 16, color: Colors.DefaultPrimaryColor },
    pickerTextActive: { color: Colors.AccentColor, fontWeight: '600' },
    pickerSubText: { fontSize: 12, color: Colors.SecondaryText, marginTop: 2 },
    tray: { backgroundColor: Colors.cardBackgroundColor, borderTopWidth: 1, borderTopColor: Colors.InputBorderNormal, paddingHorizontal: 16, paddingVertical: 10 },
    trayHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
    trayCount: { flex: 1, fontSize: 14, color: Colors.DefaultPrimaryColor },
    trayList: { maxHeight: 120, marginTop: 8 },
    trayListContent: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    trayChip: { flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '100%', paddingLeft: 10, paddingRight: 6, paddingVertical: 5, borderRadius: 14, backgroundColor: Colors.GreyContentBackground, borderWidth: 1, borderColor: Colors.InputBorderNormal },
    trayChipText: { flexShrink: 1, fontSize: 13, color: Colors.DefaultPrimaryColor },
    trayChipClose: { fontSize: 18, color: Colors.ActionButtonColor },
    noMapText: { padding: 16, fontSize: 14, color: Colors.SecondaryText },
    mapContainerLight: { flex: 1, backgroundColor: Colors.cardBackgroundColor },
});

export default MapPickerScreen;

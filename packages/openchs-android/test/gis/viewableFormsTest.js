import {assert} from "chai";
import {formConceptsFor, registrationOnly, viewableForms} from "../../src/gis/viewableForms";

const household = {name: "Household", uuid: "st-household"};
const sanitationProgram = {name: "Sanitation program", uuid: "p-sanitation"};
const water = {name: "Water", uuid: "et-water"};
const daily = {name: "Daily Reporting", uuid: "et-daily"};
const form = name => ({name});

// As the real services behave: once a worker has any programme, asking for encounter types with the
// programmes returns the programme ones only.
function services({programs = [sanitationProgram]} = {}) {
    return {
        programService: {getAllowedViewPrograms: () => programs},
        encounterTypeService: {
            getAllowedViewEncounterTypes: (subjectTypes, withPrograms) => (withPrograms.length === 0 ? [water] : [daily]),
        },
        formMappingService: {
            findRegistrationForm: () => form("Household form"),
            findFormForProgramEnrolment: program => form(program.name + " enrolment"),
            findFormForEncounterType: encounterType => form(encounterType.name + " form"),
            findProgramUUIDForEncounterType: encounterType => (encounterType === daily ? "p-sanitation" : undefined),
        },
    };
}

describe("viewableForms", () => {
    it("keeps the general visits of a worker who also has a programme", () => {
        const forms = viewableForms({subjectType: household, ...services()});
        assert.sameMembers(forms.others.map(one => one.name),
            ["Sanitation program enrolment", "Water form", "Daily Reporting form"]);
    });

    it("names each form by the id its visits are recorded under", () => {
        const {byId} = viewableForms({subjectType: household, ...services()});
        assert.sameMembers(Object.keys(byId), [
            "enrol:Household:Sanitation program", "enc:Household:Water",
            "penc:Household:Sanitation program:Daily Reporting"]);
        assert.equal(byId["enc:Household:Water"].name, "Water form");
    });

    it("offers the general visits alone to a worker with no programme", () => {
        const forms = viewableForms({subjectType: household, ...services({programs: []})});
        assert.deepEqual(forms.others.map(one => one.name), ["Water form"]);
        assert.equal(forms.registration.name, "Household form");
    });
});

describe("formConceptsFor", () => {
    const conceptsOn = one => ({"Water form": [{uuid: "c-meter"}], "Daily Reporting form": [{uuid: "c-complete"}]}[one.name] || []);
    const byId = {"enc:Household:Water": form("Water form"),
        "penc:Household:Sanitation program:Daily Reporting": form("Daily Reporting form")};

    it("lists what each form of the map can answer", () => {
        const carried = formConceptsFor({byId, conceptsOn});
        assert.deepEqual([...carried["enc:Household:Water"]], ["c-meter"]);
        assert.deepEqual([...carried["penc:Household:Sanitation program:Daily Reporting"]], ["c-complete"]);
    });

    it("says a member's form answers none: a house is not coloured by a member's answers", () => {
        const memberForm = {id: "penc:Family Member:Menstrual hygiene:Menstrual hygiene Follow-up", rollup: "member"};
        const carried = formConceptsFor({byId, conceptsOn, definitions: {forms: [memberForm, {id: "enc:Household:Waste"}]}});
        assert.equal(carried[memberForm.id].size, 0);
        assert.notProperty(carried, "enc:Household:Waste");
    });
});

describe("registrationOnly", () => {
    it("keeps a question off the visit scan only when no visit form can answer it", () => {
        const onRegistration = [{uuid: "c-occupancy"}, {uuid: "c-toilet"}];
        const onOthers = [{uuid: "c-toilet"}, {uuid: "c-meter"}];
        assert.deepEqual(registrationOnly(onRegistration, onOthers), [{uuid: "c-occupancy"}]);
    });
});

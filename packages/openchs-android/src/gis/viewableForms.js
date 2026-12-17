// The forms a worker may see for one subject type, and what each can answer.
//
// The answer filters are built from these, so a form left out here is a question the map never
// offers. Kept out of MapPickerScreen so it can be tested without the screen.
import _ from "lodash";
import {Form} from "avni-models";
import {formId} from "./formRecords";

// {registration, others, byId}. `byId` names each enrolment and visit form by the id its rows are
// recorded under ("enc:Household:Water"), which is what lets the sweep open a visit only for the
// questions its own form carries.
export function viewableForms({subjectType, formMappingService, programService, encounterTypeService}) {
    const programs = programService.getAllowedViewPrograms([subjectType]);
    // Asked for separately: with any programme, getAllowedViewEncounterTypes returns the programme
    // visits only. Asking once is what kept every question of the Water, Waste and Sanitation
    // visits off the list for a worker who also had a programme.
    const general = encounterTypeService.getAllowedViewEncounterTypes([subjectType], []);
    const inProgramme = _.isEmpty(programs) ? [] : encounterTypeService.getAllowedViewEncounterTypes([subjectType], programs);
    const others = [];
    const byId = {};
    const keep = (form, id) => {
        if (!form) return;
        others.push(form);
        if (id) byId[id] = form;
    };
    _.forEach(programs, program => keep(
        formMappingService.findFormForProgramEnrolment(program, subjectType),
        formId("enrol", subjectType.name, program.name)));
    _.forEach(general, encounterType => keep(
        formMappingService.findFormForEncounterType(encounterType, Form.formTypes.Encounter, subjectType),
        formId("enc", subjectType.name, encounterType.name)));
    _.forEach(inProgramme, encounterType => {
        const programUuid = formMappingService.findProgramUUIDForEncounterType(encounterType, subjectType);
        const program = _.find(programs, {uuid: programUuid});
        // Without its programme the id cannot be formed; the form is still offered, and its visits are read in full.
        keep(formMappingService.findFormForEncounterType(encounterType, Form.formTypes.ProgramEncounter, subjectType),
            program ? formId("penc", subjectType.name, program.name, encounterType.name) : null);
    });
    return {registration: formMappingService.findRegistrationForm(subjectType), others: _.uniq(others), byId};
}

// {form id: Set of the concept uuids that form carries}. A member's form is given an empty set: a
// house takes its answers from its own forms, so nothing on a member's visit is worth opening.
export function formConceptsFor({byId = {}, conceptsOn, definitions = null}) {
    const carried = _.mapValues(byId, form => new Set(_.map(conceptsOn(form), "uuid")));
    _.forEach(_.get(definitions, "forms", []), form => {
        if (form.rollup === "member" && !carried[form.id]) carried[form.id] = new Set();
    });
    return carried;
}

// The registration questions no other form can answer: only these may be left out of the visit scan.
export function registrationOnly(registrationConcepts, otherConcepts) {
    const elsewhere = new Set(_.map(otherConcepts, "uuid"));
    return _.filter(registrationConcepts, concept => !elsewhere.has(concept.uuid));
}

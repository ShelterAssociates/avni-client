import AbstractFormElement from "./AbstractFormElement";
import PropTypes from "prop-types";
import IndividualService from "../../../service/IndividualService";
import EntityService from "../../../service/EntityService";
import _ from "lodash";
import {TouchableOpacity, View} from "react-native";
import Icon from "react-native-vector-icons/MaterialCommunityIcons";
import Colors from "../../primitives/Colors";
import React from "react";
import {Concept, GroupRole, SubjectType} from "openchs-models";
import TypedTransition from "../../../framework/routing/TypedTransition";
import IndividualSearchView from "../../individual/IndividualSearchView";
import {Text} from "native-base";
import Entypo from "react-native-vector-icons/Entypo";
import AddressLevelService from "../../../service/AddressLevelService";
import CHSNavigator from "../../../utility/CHSNavigator";
import {mapEntry} from "../../../gis/mapEntry";
import {ensureMapRegistrationSubjectTypes, mapRegistrationSubjectTypes} from "../../../gis/mapRegistrationForms";
import {initialSlumUuid, pickerTarget, toggleDiff} from "../../../gis/subjectPicker";

class SubjectFormElement extends AbstractFormElement {
    SWITCH_TO_SEARCH_UI_THRESHOLD: number = 30;

    constructor(props, context) {
        super(props, context);
        this.individualService = context.getService(IndividualService);
        this.entityService = context.getService(EntityService);
    }

    getSubjectOptions() {
        const {answersToShow, answersToExclude} = this.props.element;
        const subjectOptions = [];
        if (!_.isEmpty(answersToShow)) {
            answersToShow.map(uuid => {
                if (_.includes(answersToExclude, uuid)) return;
                const subject = this.individualService.findByUUID(uuid);
                if (subject != null && this.individualService.unVoided(subject)) {
                    subjectOptions.push(subject);
                }
            });
            return _.sortBy(subjectOptions, ['nameString']);
        }
        const allSubjects = this.individualService.getAllBySubjectTypeUUID(this.subjectTypeUUID());
        if (_.isEmpty(answersToExclude)) return allSubjects;
        return _.filter(allSubjects, subject => !_.includes(answersToExclude, subject.uuid));
    }

    // Where the subject type lives on the slum map, the map replaces the search page.
    renderSearchIcon() {
        const onMap = !!this.mapTarget();
        return <TouchableOpacity activeOpacity={0.5} onPress={onMap ? () => this.openMap() : this.search.bind(this)} transparent>
            <Icon name={onMap ? "map-search-outline" : "magnify"}
                  style={{color: Colors.ActionButtonColor, fontSize: 30, marginLeft: 10}}/>
        </TouchableOpacity>
    }

    mapTarget() {
        if (this._mapTarget !== undefined) return this._mapTarget;
        const chosen = mapRegistrationSubjectTypes();
        if (_.isNil(chosen)) {
            ensureMapRegistrationSubjectTypes(() => this.forceUpdate());
            return null;
        }
        const {slums, available} = mapEntry(this.getService(AddressLevelService));
        const subjectType = available && this.subjectTypeUUID()
            ? this.entityService.findByUUID(this.subjectTypeUUID(), SubjectType.schema.name) : null;
        const plain = type => ({name: type.name, group: type.isGroup(), household: type.isHousehold()});
        const groupTypes = subjectType ? this.entityService.getAll(GroupRole.schema.name)
            .filtered('voided = false AND memberSubjectType.uuid = $0', subjectType.uuid)
            .map(role => plain(role.groupSubjectType)) : [];
        const target = subjectType
            ? pickerTarget({subjectType: plain(subjectType), chosenMapTypeNames: chosen, groupTypesOfMember: groupTypes})
            : null;
        this._mapTarget = target ? {...target, slums} : null;
        return this._mapTarget;
    }

    // The worker's own subject's slum first, else the slum most eligible or chosen subjects live in.
    openMap() {
        this.dismissKeyboard();
        const target = this.mapTarget();
        const {element, value, subjectUUID} = this.props;
        const selected = _.compact(_.castArray(_.get(value, 'answer') || []));
        const locationOf = uuid => _.get(this.individualService.findByUUID(uuid), 'lowestAddressLevel.uuid');
        const own = subjectUUID && locationOf(subjectUUID);
        const addresses = own ? [own] : _.compact(_.map(_.take([...selected, ...(element.answersToShow || [])], 50), locationOf));
        CHSNavigator.navigateToMapSelect(this, {
            slums: target.slums,
            initialSlumUuid: initialSlumUuid(target.slums, addresses),
            subjectTypeName: target.mapSubjectTypeName,
            selection: {
                kind: target.kind,
                multi: element.isMultiSelect(),
                answersToShow: element.answersToShow,
                answersToExclude: element.answersToExclude,
                selected,
                title: this.I18n.t(element.name),
                onDone: picked => this.applyMapSelection(selected, picked),
            },
        });
    }

    // The answer actions toggle. One batched dispatch runs the form's rules once; a question inside
    // a group has no batched form, so it goes one subject at a time.
    applyMapSelection(before, after) {
        const changed = toggleDiff(before, after);
        if (_.isEmpty(changed)) return;
        const base = {formElement: this.props.element, parentFormElement: this.props.parentElement,
            questionGroupIndex: this.props.questionGroupIndex};
        if (!this.props.element.isMultiSelect()) {
            this.dispatchAction(this.props.actionName, {...base, answerUUID: _.first(after) || _.first(before)});
        } else if (!this.props.parentElement) {
            this.dispatchAction(this.props.actionName, {...base, answerUUIDs: changed});
        } else {
            changed.forEach(uuid => this.dispatchAction(this.props.actionName, {...base, answerUUID: uuid}));
        }
    }

    toggleFormElementAnswerSelection(subjectUUID) {
        this.dispatchAction(this.props.actionName, {
            formElement: this.props.element,
            answerUUID: subjectUUID,
            parentFormElement: this.props.parentElement,
            questionGroupIndex: this.props.questionGroupIndex,
        });
    }

    subjectTypeUUID() {
        return this.props.element.concept.recordValueByKey(Concept.keys.subjectTypeUUID);
    }

    search() {
        this.dismissKeyboard();
        const subjectTypeUUID = this.subjectTypeUUID();
        if (subjectTypeUUID) {
            const subjectType = this.entityService.findByUUID(subjectTypeUUID, SubjectType.schema.name);
            TypedTransition.from(this).bookmark().with(
                {
                    showHeader: true,
                    hideBackButton: false,
                    memberSubjectType: subjectType,
                    allowedSubjectUUIDs: this.props.element.answersToShow,
                    excludedSubjectUUIDs: this.props.element.answersToExclude,
                    onIndividualSelection: (source, individual) => {
                        TypedTransition.from(source).popToBookmark();
                        this.dispatchAction(this.props.actionName, {
                            formElement: this.props.element,
                            answerUUID: individual.uuid,
                            parentFormElement: this.props.parentElement,
                            questionGroupIndex: this.props.questionGroupIndex,
                        });
                    }
                }).to(IndividualSearchView, true);
        }
    }

    renderAnswer(subject) {
        if (subject) {
            return <View style={{
                flexDirection: 'row',
                borderWidth: 0.5,
                borderRadius: 10,
                alignItems: 'center',
                paddingHorizontal: 5,
                paddingVertical: 2,
                backgroundColor: Colors.GreyBackground,
                marginLeft: 5,
            }}>
                <Text>{subject.nameStringWithUniqueAttribute}</Text>
                <TouchableOpacity onPress={() => this.toggleFormElementAnswerSelection(subject.uuid)}>
                    <Entypo name='cross' style={{fontSize: 20, color: Colors.ActionButtonColor, marginLeft: 5}}/>
                </TouchableOpacity>
            </View>
        }
    }
}

export default SubjectFormElement;

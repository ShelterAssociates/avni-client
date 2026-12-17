// The order, names and headings of the "Colour houses by" list, as the GIS server's menu sets them.
//
// Without a menu the list is in the order the app builds it: duplicates, the form filters, pre/post,
// follow-ups, required forms, then the answer questions. With one, the office decides: each menu
// line names a filter by a key and says where it goes, what it is called, which heading it sits
// under and whether it shows at all. A filter the menu does not mention is kept, after the listed
// ones, so a question added on the server is never lost for want of a menu line.
//
// Access is untouched by any of this: the menu only arranges the filters this worker was already
// given. A line for a filter the worker does not have is simply skipped.
import _ from "lodash";

// The server's name for each filter (avni/filter_menu.py builds the same strings).
export function menuKey(filter) {
    switch (filter.kind) {
        case "duplicates": return "duplicates";
        case "completion": return `form:${filter.definition.id}`;
        case "stage": return `stage:${filter.definition.id}`;
        case "impactPair": return filter.pair.id;        // already "pair:<id>"
        case "followUp": return filter.rule.id;          // already "followup:<id>"
        case "completeness": return "required";
        case "anomaly": return "anomaly";
        case "filledBy": return `filledby:${filter.definition.id}`;
        case "rule": return filter.ruleFilter.id;        // already "rule:<id>"
        case "concept": return `concept:${filter.concept.uuid}`;
        default: return filter.key;
    }
}

export function arrangeFilters(filters, menu) {
    if (!_.isArray(menu) || _.isEmpty(menu)) return filters;
    const byKey = _.keyBy(filters, menuKey);
    const mentioned = new Set(_.map(menu, "key"));
    const groups = [];        // [{heading, filters}] where a heading first appears; "" is a group of one
    const byHeading = {};
    _.forEach(menu, line => {
        const filter = byKey[line.key];
        if (!filter || line.show === false) return;
        const heading = _.trim(line.heading);
        const placed = {...filter, label: _.trim(line.label) || filter.label, heading};
        if (!heading) {
            groups.push({heading, filters: [placed]});
        } else if (byHeading[heading]) {
            byHeading[heading].filters.push(placed);
        } else {
            byHeading[heading] = {heading, filters: [placed]};
            groups.push(byHeading[heading]);
        }
    });
    const unlisted = _.filter(filters, filter => !mentioned.has(menuKey(filter)));
    return [..._.flatMap(groups, "filters"), ...unlisted];
}

const HEADING_LABEL_STYLE = {fontWeight: "bold"};
const headingValue = heading => `__heading__:${heading}`;

// The rows for react-native-dropdown-picker. A heading is a row of its own that cannot be picked,
// with its filters as children. The library splices each child in straight after its parent, which
// reverses them, so the children are handed over last and backwards to come out in order.
export function dropdownItems(filters, first) {
    const top = [{...first, selectable: true}];
    const children = [];
    const seen = new Set();
    _.forEach(filters, filter => {
        const item = {label: `${filter.label} (${filter.count})`, value: filter.key, selectable: true};
        if (!filter.heading) {
            top.push(item);
            return;
        }
        if (!seen.has(filter.heading)) {
            seen.add(filter.heading);
            top.push({label: filter.heading, value: headingValue(filter.heading), selectable: false, labelStyle: HEADING_LABEL_STYLE});
        }
        children.push({...item, parent: headingValue(filter.heading)});
    });
    return [...top, ..._.reverse(children)];
}

export function hasHeadings(filters) {
    return _.some(filters, "heading");
}

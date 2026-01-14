/* eslint-disable no-useless-escape */
'use strict';
/**
 * Utility functions to handle JSS objects (JS literal objects with similar CSS structure)
 */
const utils = require('./utils');
const JSS = {};

// returns a new JSS with flattened selectors
JSS.flattenSelectors = function (newJss /*:Jss*/, jss /*:Jss*/, parent /*:string*/) {
    let props;
    let value;
    let selector;

    parent = parent || '';
    selector = parent;

    for (const rule in jss) {
        props = jss[rule];
        for (const prop in props) {
            value = props[prop];
            // prop is not a prop
            if (typeof value === 'object') {
                // prop is a media query
                if (/^@media|@supports|@container/.test(prop)) {
                    if (!newJss[prop]) {
                        newJss[prop] = {};
                    }
                    newJss[prop][parent ? `${parent} ${rule}` : rule] = value;
                } else {
                    JSS.flattenSelectors(newJss, props, parent ? `${parent} ${rule}` : rule);
                }
            } /*if (typeof value === 'string' || typeof value === 'number')*/
            // prop is prop
            else {
                selector = parent ? `${parent} ${rule}` : rule;
                if (!newJss[selector]) {
                    newJss[selector] = {};
                }
                newJss[selector][prop] = value;
            }
        }
    }
    return newJss;
};

// read a flat JSS and build an Extracted object
JSS.extractProperties = function (extracted /*:Extracted*/, jss /*:JssFlat*/, block /*:string*/) /*:Extracted*/ {
    let props;
    let prop;

    block = block || 'main';

    for (const selector in jss) {
        props = jss[selector];
        // if selector is a media query
        if (/^@media|@supports|@container/.test(selector)) {
            JSS.extractProperties(extracted, props, selector);
        } else {
            for (prop in props) {
                if (!extracted[block]) {
                    extracted[block] = [];
                }
                extracted[block].push({
                    selector: selector,
                    prop: prop,
                    value: props[prop],
                });
            }
        }
    }

    return extracted;
};

// Paged media pseudo-classes that shouldn't be combined with other selectors (#580)
// These are rarely used and can cause some browsers to reject entire rules
const PAGED_MEDIA_PSEUDOS = [':left', ':right', ':first'];

// Check if a selector contains paged media pseudo-classes
JSS.hasPagedMediaPseudo = function (selector) {
    return PAGED_MEDIA_PSEUDOS.some((pseudo) => selector.includes(pseudo));
};

// combine selectors in an extracted object
// Optimized from O(n²) to O(n) using inverted hash approach (#234)
JSS.combineSelectors = function (extracted /*:Extracted*/) /*:Extracted*/ {
    let extracts;
    for (const block in extracted) {
        extracts = extracted[block];
        // Use an inverted hash where key is "prop:value" and value is the first index with that combination
        const propValueMap = {};

        for (let i = 0, l = extracts.length; i < l; i += 1) {
            const extract = extracts[i];
            if (!extract.selector) continue;

            const key = `${extract.prop}:${extract.value}`;

            // Don't combine selectors with paged media pseudo-classes (#580)
            // These can cause entire rules to be rejected in some browsers
            const hasPagedPseudo = JSS.hasPagedMediaPseudo(extract.selector);

            if (hasPagedPseudo) {
                // Skip combining - keep this selector separate
                continue;
            }

            if (propValueMap[key] !== undefined) {
                const firstIndex = propValueMap[key];
                // Only combine if the first selector also doesn't have paged media pseudo
                if (!JSS.hasPagedMediaPseudo(extracts[firstIndex].selector)) {
                    extracts[firstIndex].selector += `, ${extract.selector}`;
                    extract.selector = false; // marking for removal
                }
            } else {
                propValueMap[key] = i;
            }
        }
    }
    return extracted;
};

JSS.extractedToStylesheet = function (extracted /*:Extracted*/) /*:Stylesheet*/ {
    const stylesheet = {};

    for (const block in extracted) {
        extracted[block].forEach(function (extracts) {
            if (extracts.selector) {
                if (!stylesheet[block]) {
                    stylesheet[block] = {};
                }
                if (!stylesheet[block][extracts.selector]) {
                    stylesheet[block][extracts.selector] = {};
                }
                stylesheet[block][extracts.selector][extracts.prop] = extracts.value;
            }
        });
    }

    return stylesheet;
};

// transforms jss to css
JSS.jssToCss = function (jss /*:Jss*/, options /*:Options*/) {
    let css = [];
    let extracted /*:Extracted*/;
    const tab =
        (options && options.tabWidth && utils.repeatString(' ', parseInt(options.tabWidth, 10))) ||
        utils.repeatString(' ', 2);

    // Sort by specificity when sortBySpecificity option is set (#853)
    const sortBySpecificity = options && options.sortBySpecificity;

    // flatten nested selectors
    jss = JSS.flattenSelectors({}, jss);

    // extract properties
    extracted = JSS.extractProperties({}, jss);

    // combine the selectors in the stylesheet
    extracted = JSS.combineSelectors(extracted);

    // build stylesheet object from extract
    const stylesheet = JSS.extractedToStylesheet(extracted); /*:Stylesheet*/

    // finally, write css
    // First write the main block
    JSS.writeBlockToCSS(css, stylesheet.main, tab, '', sortBySpecificity);
    // Next write any media query blocks
    if (options && typeof options.breakPoints === 'object') {
        for (const label in options.breakPoints) {
            const block = options.breakPoints[label];
            if (block && stylesheet[block]) {
                css.push(`${block} {`);
                JSS.writeBlockToCSS(css, stylesheet[block], tab, tab, sortBySpecificity);
                css.push('}');
            }
        }
    }

    css = css.length > 0 ? `${css.join('\n')}\n` : '';

    return css;
};

// Calculate CSS specificity for a selector (#853)
// Returns [ids, classes, elements] tuple
JSS.calculateSpecificity = function (selector) {
    // Count IDs
    const ids = (selector.match(/#[a-zA-Z_-][a-zA-Z0-9_-]*/g) || []).length;
    // Count classes, attributes, and pseudo-classes (but not pseudo-elements)
    const classes = (selector.match(/\.[a-zA-Z_-][a-zA-Z0-9_-]*|\[[^\]]+\]|:[a-zA-Z-]+(?!\()/g) || []).length;
    // Count elements and pseudo-elements
    const elements = (selector.match(/::[a-zA-Z-]+/g) || []).length;

    return [ids, classes, elements];
};

// Compare two specificity tuples
JSS.compareSpecificity = function (a, b) {
    // Compare IDs first
    if (a[0] !== b[0]) return a[0] - b[0];
    // Then classes
    if (a[1] !== b[1]) return a[1] - b[1];
    // Then elements
    return a[2] - b[2];
};

JSS.writeBlockToCSS = function (css, block, tab, indent, sortBySpecificity) {
    if (!block) return;

    indent = indent || '';

    let selectors = Object.keys(block);

    // Sort selectors by specificity (lower specificity first) if enabled (#853)
    if (sortBySpecificity) {
        selectors = selectors.sort((a, b) => {
            const specA = JSS.calculateSpecificity(a);
            const specB = JSS.calculateSpecificity(b);
            return JSS.compareSpecificity(specA, specB);
        });
    }

    for (const selector of selectors) {
        css.push(`${indent + selector} {`);
        for (const prop in block[selector]) {
            css.push(`${indent + tab + prop}: ${block[selector][prop]};`);
        }
        css.push(`${indent}}`);
    }
};

module.exports = JSS;

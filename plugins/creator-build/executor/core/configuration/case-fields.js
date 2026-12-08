'use strict';

const { caseTemplate } = require('./case-templates');
const { gameKey } = require('./openpaas-game');
const { readLegacyOpenPaasTimeout, uploadTimeoutKey } = require('./openpaas-form');
const { agcConfigField } = require('./agc-material');
const { androidApiLevelControlId } = require('./android-api-level');

const own = (value, key) => value != null && Object.prototype.hasOwnProperty.call(value, key);
const identifier = /^[a-z\d_][a-z\d_.-]*$/i;
const restricted = /^(?:buildPath|outputName|taskName|platform|builderPlatform|buildMode|licenseAgreement|autoBuildWithOtherPlatforms)$/i;
const privateField = /password|secret|token|app.?id|game.?id|xxtea|certificate|private|keystore|credential|upload/i;

function validFieldKey(key) {
    return typeof key === 'string' && identifier.test(key)
        && key.split('.').every(part => /^[a-z\d_][a-z\d_-]*$/i.test(part)
            && !['__proto__', 'prototype', 'constructor'].includes(part));
}

function readOptionPath(values, key) {
    if (own(values, key)) return values[key];
    return key.split('.').reduce((current, part) => own(current, part) ? current[part] : undefined, values);
}

function readFieldValue(values, key) {
    const value = readOptionPath(values, key);
    const openPaasPrefix = 'packages.openpaas.';
    if (value !== undefined || !key.startsWith(openPaasPrefix)) return value;
    return readLegacyOpenPaasTimeout(readOptionPath(values, 'packages.openpaas'), key.slice(openPaasPrefix.length));
}

function schemaFields(identity, schema) {
    const base = caseTemplate(identity);
    if (!base || !schema) return [];
    const aliases = new Map(Object.keys(base).map(purpose => [base[purpose].key, purpose]));
    const fields = [];
    function visit(node, key, binding, ancestor, builtinView = false) {
        const presentation = node?.editPresentationOptions;
        if (!node) return;
        const game = builtinView && key === gameKey && node.type === 'string';
        const uploadTimeout = builtinView && key === uploadTimeoutKey && node.type === 'string';
        const reason = ancestor || (node.sensitive === true || key && privateField.test(key) && !game && !uploadTimeout ? 'FIELD_PROTECTED'
            : builtinView && key === agcConfigField ? 'FIELD_ENVIRONMENT_MATERIAL'
            : key && (!validFieldKey(key) || restricted.test(key.split('.').pop())) ? 'FIELD_PROTECTED'
                : node.hidden === true && !game ? 'FIELD_HIDDEN'
                    : presentation?.readonly || presentation?.disabled ? 'FIELD_READONLY' : undefined);
        if (node.properties && typeof node.properties === 'object') {
            for (const [name, child] of Object.entries(node.properties))
                visit(child, key ? key + '.' + name : name, binding, reason, builtinView);
            return;
        }
        if (!key) return;
        const type = node.type === 'integer' ? 'number' : node.type;
        const primitive = ['boolean', 'string', 'number'].includes(type);
        const androidApiLevel = Boolean(builtinView && ['string', 'number'].includes(type) && androidApiLevelControlId(key));
        const control = game ? 'game' : primitive && (androidApiLevel || node.builderMenu || Array.isArray(node.enum) && type !== 'boolean' ? 'menu'
            : { boolean: 'toggle', string: 'text', number: 'number' }[type]);
        const purpose = aliases.get(key) || key;
        fields.push({ purpose, key, type, control, property: node, binding: { key, ...binding },
            ...(androidApiLevel && { androidApiLevel }),
            unavailable: reason || (!control ? 'FIELD_CONTROL_UNSUPPORTED' : undefined) });
    }
    visit(schema.common, '', { schemaOwner: 'common' });
    if (identity.adapter === 'creator2') {
        visit(schema.platformOptions, '', { schemaOwner: 'platform' });
    } else {
        for (const plugin of schema.platformOptions?.plugins || []) {
            const prefix = 'packages.' + plugin.pluginId;
            const reason = /^[a-z\d_-]+$/i.test(plugin.pluginId) && plugin.optionsKey === prefix ? undefined : 'FIELD_BINDING_UNVERIFIED';
            const builtinView = plugin.builtin === true && Boolean(plugin.views?.length);
            visit(plugin, prefix, { schemaOwner: 'platform', pluginId: plugin.pluginId, optionsKey: plugin.optionsKey }, reason, builtinView);
        }
    }
    const counts = new Map();
    for (const field of fields) counts.set(field.purpose, (counts.get(field.purpose) || 0) + 1);
    return fields.map(field => counts.get(field.purpose) > 1 && !field.unavailable
        ? { ...field, unavailable: 'FIELD_BINDING_AMBIGUOUS' } : field);
}

function fieldDefinitions(identity, schema) {
    const base = caseTemplate(identity);
    if (!base || !schema) return base;
    const found = new Map(schemaFields(identity, schema).filter(field => !field.unavailable).map(field => [field.purpose, field]));
    return Object.fromEntries([...new Set([...Object.keys(base), ...found.keys()])]
        .filter(purpose => found.has(purpose)).map(purpose => [purpose, found.get(purpose)]));
}

function targetPurposes(targets, fields) {
    if (targets === undefined) return ['name', 'compression'];
    if (targets === null) return Object.keys(fields);
    const purposes = Object.keys(targets);
    if (purposes.includes('remote') && !purposes.includes('compression')) purposes.push('compression');
    return purposes;
}

module.exports = { schemaFields, fieldDefinitions, targetPurposes, validFieldKey, readFieldValue };

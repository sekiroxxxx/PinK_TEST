'use strict';

function fieldControlId(field) {
    const keys = field.binding.state.slice(1);
    return field.control === 'scene' ? 'builder-start-scene' : 'field-' + (keys[0] === 'packages'
        ? 'package:' + keys[1] + ':' + keys.slice(2).join('-') : keys.join('-'));
}
function schemaFormFields(schema, definition) {
    const fields = [];
    function visit(node, keys) {
        if (!node || typeof node !== 'object') throw new Error('FORM_SCHEMA_UNAVAILABLE');
        if (node.properties) {
            for (const [key, child] of Object.entries(node.properties)) visit(child, keys.concat(key));
            return;
        }
        const declared = definition.fields.find(field => JSON.stringify(field.binding.state.slice(1)) === JSON.stringify(keys));
        const key = keys.join('.');
        const id = declared ? fieldControlId(declared) : key === 'startScene' ? 'builder-start-scene'
            : key === 'binGroupConfig.enable' ? 'field-binGroupConfig' : 'field-' + (keys[0] === 'packages'
            ? 'package:' + keys[1] + ':' + keys.slice(2).join('-') : keys.join('-'));
        fields.push({ id, key: declared?.key || key, type: node.type, label: typeof node.label === 'string' ? node.label : undefined,
            hidden: node.hidden === true, control: Array.isArray(node.enum) ? 'enum' : node.type });
    }
    visit(schema.common, []);
    if (!schema.platformOptions || !Array.isArray(schema.platformOptions.plugins)) throw new Error('FORM_SCHEMA_UNAVAILABLE');
    for (const plugin of schema.platformOptions.plugins) visit(plugin, ['packages', plugin.pluginId]);
    return fields;
}
module.exports = { fieldControlId, schemaFormFields };

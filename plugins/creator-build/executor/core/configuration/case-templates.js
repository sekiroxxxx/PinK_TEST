'use strict';

const templates = {
    creator2: {
        name: { key: 'project.title', type: 'string', control: 'text' },
        compression: { key: 'project.mainCompressionType', type: 'string', control: 'menu' },
        remote: { key: 'project.mainIsRemote', type: 'boolean', control: 'toggle' },
        sourceMaps: { key: 'local.sourceMaps', type: 'boolean', control: 'toggle' },
        buildScriptsOnly: { key: 'local.buildScriptsOnly', type: 'boolean', control: 'toggle' },
        md5: { key: 'project.md5Cache', type: 'boolean', control: 'toggle' },
    },
    creator3: {
        name: { key: 'name', type: 'string', control: 'text' },
        compression: { key: 'mainBundleCompressionType', type: 'string', control: 'menu' },
        remote: { key: 'mainBundleIsRemote', type: 'boolean', control: 'toggle' },
        sourceMaps: { key: 'sourceMaps', type: 'string', control: 'menu' },
        md5: { key: 'md5Cache', type: 'boolean', control: 'toggle' },
    },
};

function caseTemplate(identity) {
    const major = /^(2|3)\./.exec(identity?.creatorVersion);
    return major && identity.adapter === 'creator' + major[1] ? templates[identity.adapter] : undefined;
}

module.exports = { caseTemplate };

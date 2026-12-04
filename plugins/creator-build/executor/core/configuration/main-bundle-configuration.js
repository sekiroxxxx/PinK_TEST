'use strict';

function lockedRemoteValue(compression) {
    if (compression === 'zip') return true;
    if (compression === 'subpackage') return false;
    return undefined;
}

function supportsBundleLink(identity, fields) {
    return identity.adapter === 'creator3' && fields.compression?.type === 'string' && fields.remote?.type === 'boolean';
}

function linkedMainBundleFields(fields, compressionKey, remoteKey) {
    const compression = fields.findIndex(field => field.key === compressionKey
        && field.enum?.some(value => lockedRemoteValue(value) !== undefined));
    if (compression < 0 || !fields.slice(compression + 1).some(field => field.key === remoteKey)) return undefined;
    return [compressionKey, remoteKey];
}

module.exports = { linkedMainBundleFields, lockedRemoteValue, supportsBundleLink };

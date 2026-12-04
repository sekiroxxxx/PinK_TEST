'use strict';

const { createHash } = require('crypto');

function contentDigest(value) {
    function canonical(node) {
        if (Array.isArray(node)) return '[' + node.map(item => canonical(item ?? null)).join(',') + ']';
        if (!node || typeof node !== 'object') return JSON.stringify(node);
        return '{' + Object.keys(node).sort().filter(key => node[key] !== undefined)
            .map(key => JSON.stringify(key) + ':' + canonical(node[key])).join(',') + '}';
    }
    return createHash('sha256').update(canonical(value)).digest('hex');
}

module.exports = { contentDigest };

'use strict';

function buildPlatformScope(catalog, registered, platformId = item => item.id) {
    const scope = new Map(registered.map(id => [id, { reason: 'BUILD_PLATFORM_NO_CATALOG_ENTRY' }]));
    for (const item of catalog.platforms) {
        const id = platformId(item);
        const previous = scope.get(id);
        if (!previous) continue;
        scope.set(id, previous.reason === 'BUILD_PLATFORM_NO_CATALOG_ENTRY'
            ? { categoryId: item.categoryId } : { reason: 'BUILD_PLATFORM_CATALOG_AMBIGUOUS' });
    }
    return scope;
}

module.exports = { buildPlatformScope };

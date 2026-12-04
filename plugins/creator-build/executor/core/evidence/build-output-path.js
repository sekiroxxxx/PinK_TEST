'use strict';

const fs = require('fs');
const path = require('path');

function lstatIfExists(file) {
    try { return fs.lstatSync(file); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function assertProjectOutput(projectPath, output, { mustExist = false } = {}) {
    const root = fs.realpathSync(projectPath);
    const relative = path.relative(root, output);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
        throw new Error('BUILD_OUTPUT_OUTSIDE_PROJECT');
    }
    let current = root;
    for (const part of relative.split(path.sep)) {
        current = path.join(current, part);
        const stat = lstatIfExists(current);
        if (!stat) {
            if (!mustExist) return;
            throw new Error('BUILD_OUTPUT_MISSING');
        }
        if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('BUILD_OUTPUT_UNSAFE');
    }
}

function assertTaskOutput(projectPath, output, preparedOutput) {
    if (path.relative(path.dirname(preparedOutput), path.dirname(output)) !== '') {
        throw new Error('BUILD_TASK_SCOPE_MISMATCH');
    }
    assertProjectOutput(projectPath, output);
}

function checkWebEntryPoint(projectPath, task) {
    if (task.state !== 'success' || !['web-desktop', 'web-mobile'].includes(task.builderPlatform)) return;
    const file = path.join(task.outputPath, 'index.html');
    try {
        assertProjectOutput(projectPath, task.outputPath, { mustExist: true });
        const stat = lstatIfExists(file);
        if (!stat) throw new Error('BUILD_ARTIFACT_MISSING');
        if (!stat.isFile()) throw new Error('BUILD_ARTIFACT_NOT_FILE');
        if (!stat.size) throw new Error('BUILD_ARTIFACT_EMPTY');
        return { status: 'passed', path: file, size: stat.size };
    } catch (error) {
        return { status: 'failed', path: file, reason: error.code || error.message };
    }
}

module.exports = { assertProjectOutput, assertTaskOutput, checkWebEntryPoint, lstatIfExists };

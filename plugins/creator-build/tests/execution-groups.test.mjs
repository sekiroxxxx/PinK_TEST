import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { definitionFor, preparePreview } from '../plugin/cases.mjs';
import { newTask } from '../plugin/results.mjs';
import { executeGroups } from '../plugin/group-execution.mjs';
import { previewVersions } from '../plugin/version-preview.mjs';
import { executeVersions } from '../plugin/version-execution.mjs';
import { WorkbenchSession } from '../plugin/session.mjs';
import { createPlugin } from '../plugin/index.mjs';
import creator2Build from '../executor/adapters/creator2/frozen-build.js';
import observation from '../executor/core/execution/builder-observation.js';

const platform = { categoryId: 'native', platformId: 'web-desktop' };
const width = 'packages.web-desktop.resolution.designWidth';
const identity = { creatorVersion: '3.8.7', projectPath: '/fixture' };
const definition = definitionFor({ platform, title: 'Web Desktop', steps: [], editableFields: [
    { id: 'md5', label: 'MD5', control: 'toggle' }, { id: width, label: '宽度', control: 'number' },
] }, identity);
function member(instanceId, parameters) {
    return { instanceId, caseId: definition.id, caseRevision: definition.revision, parameters };
}
function grouped() {
    return { chainId: 'build', requestId: 'req', title: '调序比较', definitions: [definition], collection: {
        pluginId: 'creator-build', chainId: 'build', id: 'set', cases: [], groups: [
            { groupId: 'control', title: '对照', scopeId: 'web-desktop', members: [member('c-md5', { md5: true }), member('c-width', { [width]: 960 })] },
            { groupId: 'base', title: '基线', scopeId: 'web-desktop', members: [member('b-md5', { md5: false, [width]: 960 })] },
        ],
    } };
}

test('freezes one submission per group, reports exact preview membership and blocks a whole conflicting group', () => {
    const request = grouped(), target = { platformIds: ['web-desktop'] };
    let plan = preparePreview(request, target);
    assert.equal(plan.preview.canStart, true);
    assert.equal(plan.preview.plannedSubmissions, 2);
    assert.deepEqual(plan.preview.expectedItems.map(i => [i.groupId,i.id]), [
        ['control','c-md5'], ['control','c-width'], ['base','b-md5'],
    ]);
    const identical = structuredClone(request);
    identical.collection.groups[1].members[0].parameters.md5 = true;
    const sameSelections = preparePreview(identical, target);
    assert.deepEqual(sameSelections.groups[0].selection, sameSelections.groups[1].selection);
    assert.equal(sameSelections.preview.plannedSubmissions, 2);
    request.collection.groups[0].members.push(member('bad', { md5: false }));
    plan = preparePreview(request, target);
    assert.equal(plan.preview.canStart, false);
    assert.deepEqual(plan.preview.groups.map(g=>[g.status,g.plannedSubmissions]), [['blocked',0],['ready',1]]);
    assert.ok(plan.preview.items.filter(i=>i.groupId==='control').every(i=>i.status==='blocked'));
    assert.equal(plan.preview.items.find(i=>i.instanceId==='b-md5').status,'ready');
    request.collection.groups[1].scopeId = 'ios';
    assert.match(preparePreview(request,target).preview.groups[1].reason,/平台/);
});

test('multi-version execution freezes version order and separates identical native IDs and same-case revisions', async t => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'creator-version-build-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const versions = await Promise.all(['A','B'].map(async id => {
        const projectPath = join(root, id);
        await mkdir(projectPath, { recursive: true });
        return { versionItemId: id, version: id === 'A' ? '2.4.12' : '3.8.7',
            creatorPath: root, projectPath, launchMode: 'direct' };
    }));
    const drafts = versions.map((target, index) => definitionFor({
        platform, title: 'Web Desktop', steps: [],
        editableFields: [{ id: 'name', label: '游戏名称', scope: 'common', control: 'text', constraints: { minLength: index + 1 } }],
    }, { creatorVersion: target.version, projectPath: target.projectPath }));
    const request = { chainId: 'build', requestId: 'multi', title: '两代构建', target: { versionItems: versions },
        targetDefinitions: versions.map((target, index) => ({ targetItemId: target.versionItemId, definitions: [drafts[index]] })),
        collection: { pluginId: 'creator-build', chainId: 'build', id: 'multi', cases: [],
            groups: versions.map((target, index) => ({ targetItemId: target.versionItemId, title: target.version,
                groupId: 'group-' + target.versionItemId, scopeId: 'web-desktop', members: [{
                    instanceId: 'instance-' + target.versionItemId, caseId: drafts[index].id,
                    caseRevision: drafts[index].revision, parameters: { name: 'game_' + target.versionItemId },
                }] })).reverse() } };
    const sequence = [];
    const plan = await previewVersions(request, ({ cases: [item] }, { expectedTarget }) => async (session, { onProgress }) => {
        assert.equal(session.status().projectPath, expectedTarget.projectPath);
        const name = item.steps[0].target;
        const outputPath = join(expectedTarget.projectPath, 'build', 'web-desktop');
        const path = join(outputPath, 'index.html');
        await mkdir(outputPath, { recursive: true });
        await writeFile(path, name);
        onProgress({ platformId: 'web-desktop', taskId: '42', state: 'running' });
        const actual = expectedTarget.version.startsWith('2.') ? { 'project.title': name } : { name };
        return { status: 'passed', identity: { creatorVersion: expectedTarget.version, projectPath: expectedTarget.projectPath },
            buildSubmitted: true, tasks: { idle: true }, execution: { cases: [{
                platform, outcome: 'passed', task: { id: '42', state: 'success', outputPath, parameters: actual },
                configuration: { saved: actual }, artifactCheck: { path, status: 'passed', size: name.length },
            }] } };
    });
    assert.equal(plan.preview.canStart, true, plan.preview.reason);
    assert.deepEqual(plan.preview.expectedItems.map(item => item.targetItemId), ['A','B']);
    const task = newTask(plan, '0.1.0');
    const directory = join(root, 'archive');
    const sessions = {
        async acquire(target, _taskId, { targetItemId }) {
            sequence.push('open-' + targetItemId);
            this.current = targetItemId;
            return { status: () => ({ actualVersion: target.version, projectPath: target.projectPath, state: 'connected' }) };
        },
        async closeCurrent() { sequence.push('close-' + this.current); return { state: 'closed' }; },
        async finishDashboard() {},
    };
    await executeVersions({ task, directory, abort: new AbortController() }, plan, sessions, [], () => {});
    assert.deepEqual(sequence, ['open-A','close-A','open-B','close-B']);
    assert.equal(task.outcome, 'passed');
    assert.deepEqual(task.groups.map(group => [group.targetItemId, group.nativeTasks[0].id]), [['A','42'],['B','42']]);
    for (const group of task.groups) {
        const evidence = group.evidence.find(row => row.path?.endsWith('index.html'));
        assert.equal(await readFile(join(directory, evidence.path), 'utf8'), 'game_' + group.targetItemId);
    }
});

test('preparing another version reports the prior owned window closed, including when the new launch fails', async () => {
    const transitions = [];
    const target = id => ({ version: id === 'A' ? '2.4.12' : '3.8.7', projectPath: '/' + id, launchMode: 'direct' });
    const sessions = new WorkbenchSession({ assertIdle: async () => {}, direct: async options => {
        transitions.push('open ' + options.versionItemId);
        if (options.versionItemId === 'B') throw new Error('new launch blocked');
        let state = 'connected';
        const status = () => ({ state, processState: state === 'closed' ? 'closed' : 'running', pid: 42 });
        return {
            status,
            async connect() { state = 'connected'; return this; },
            async disconnect() { state = 'disconnected'; return status(); },
            async close() { transitions.push('close A'); state = 'closed'; return status(); },
            async handoff() { assert.fail('The previous preparation must remain available for execution'); },
        };
    } });
    await sessions.acquire(target('A'), 'prepare-a', { targetItemId: 'A', requestId: 'request-a' });
    await sessions.release();
    await assert.rejects(sessions.acquire(target('B'), 'prepare-b', { targetItemId: 'B', requestId: 'request-b' }), /blocked/);
    assert.deepEqual(sessions.releasedTarget, { targetItemId: 'A', requestId: 'request-a', state: 'closed', processState: 'closed', pid: 42 });
    assert.deepEqual(transitions, ['open A', 'close A', 'open B']);
});

for (const initialState of ['active', 'idle']) {
    test('version preparation preserves a running native task when A starts ' + initialState, async t => {
        const root = await mkdtemp(join(tmpdir(), 'creator-switch-queue-'));
        t.after(() => rm(root, { recursive: true, force: true }));
        const transitions = [];
        const projects = { A: join(root, 'A'), B: join(root, 'B') };
        await Promise.all(Object.values(projects).map(path => mkdir(path)));
        const versionOfA = initialState === 'active' ? '3.8.7' : '2.4.12';
        let queueState = initialState;
        let a;
        const readQueue = () => ({ free: queueState === 'idle', tasks: queueState === 'active'
            ? [{ id: 'native-job', state: 'processing', type: 'build' }] : [] });
        const sessions = new WorkbenchSession({ direct: async options => {
            const { versionItemId: id, version, projectPath } = options;
            transitions.push('open ' + id);
            let state = 'connected';
            const status = () => ({ state, pid: id === 'A' ? 42 : 43, projectPath,
                actualVersion: version, processState: state === 'closed' ? 'closed' : 'running' });
            const probe = () => {
                assert.equal(id, 'A');
                assert.equal(state, 'connected');
                transitions.push('probe A');
                return readQueue();
            };
            const panel = { async evaluate() { return true; }, mainFrame: () => ({ evaluate: probe }) };
            const creator = {
                status, version, project: projectPath,
                browser: { contexts: () => [{ pages: () => [panel] }] },
                page: { async evaluate() {
                    const { free, tasks } = probe();
                    return { free, queue: Object.fromEntries(tasks.map(task => [task.id, task])) };
                } },
                async connect() { state = 'connected'; return creator; },
                async disconnect() { state = 'disconnected'; return status(); },
                async close() { transitions.push('close ' + id); state = 'closed'; return status(); },
            };
            if (id === 'A') a = creator;
            return creator;
        } });
        const plugin = createPlugin({ outputDirectory: root }, { sessions, async prepare(session) {
            const identity = { creatorVersion: session.version, projectPath: session.project };
            if (session === a && queueState === 'active') {
                const report = await observation.observeBuilder({ host: { version: session.version, projectPath: session.project },
                    readQueue, readNative: () => assert.fail('An active queue must stop observation before reading the form') });
                assert.equal(report.tasks.idle, false);
                return { ...report, cases: [] };
            }
            return { status: 'passed', identity, cases: [{ platform, title: 'Web Desktop', steps: [], editableFields: [] }],
                tasks: { idle: true, unchanged: true } };
        } });
        const prepare = (id, requestId) => plugin.prepareCases({ chainId: 'build', targetItemId: id, requestId,
            target: { version: id === 'A' ? versionOfA : '2.4.12', launchMode: 'direct', projectPath: projects[id], creatorPath: root } });
        const first = await prepare('A', 'request-a');
        assert.equal(first.status, initialState === 'active' ? 'failed' : 'ready');
        assert.equal(Boolean(first.dispatchHold), initialState === 'active');
        queueState = 'active';
        const held = await prepare('B', 'request-b');
        assert.equal(held.status, 'failed');
        assert.match(held.dispatchHold.reason, /在途任务/);
        assert.equal(held.actualTarget?.releasedTarget, undefined);
        assert.equal(a.status().state, 'disconnected');
        assert.deepEqual(transitions, ['open A', 'probe A']);

        queueState = 'idle';
        const retried = await prepare('B', 'retry-b');
        assert.equal(retried.status, 'ready');
        assert.equal(retried.dispatchHold, undefined);
        assert.deepEqual(retried.actualTarget.releasedTarget,
            { targetItemId: 'A', requestId: 'request-a', state: 'closed', processState: 'closed', pid: 42 });
        assert.deepEqual(transitions, ['open A', 'probe A', 'probe A', 'close A', 'open B']);
    });
}

test('an unreadable Builder queue keeps the previous Creator window and pauses dispatch', async () => {
    let state = 'connected';
    const creator = {
        version: '3.8.7', status: () => ({ state }),
        page: { async evaluate() { throw new Error('queue read failed'); } },
        async connect() { state = 'connected'; return creator; },
        async disconnect() { state = 'disconnected'; return creator.status(); },
        async close() { assert.fail('An unreadable queue must preserve the window'); },
    };
    const sessions = new WorkbenchSession({ async direct(options) {
        assert.equal(options.versionItemId, 'A');
        return creator;
    } });
    const target = { version: '3.8.7', projectPath: '/A', launchMode: 'direct' };
    await sessions.acquire(target, 'prepare', { targetItemId: 'A', requestId: 'first' });
    await sessions.release();
    await assert.rejects(sessions.acquire({ ...target, projectPath: '/B' }, 'prepare', { targetItemId: 'B', requestId: 'second' }),
        { outcome: 'unknown', message: /queue read failed/ });
    assert.equal(state, 'disconnected');
    assert.equal(sessions.releasedTarget, undefined);
    assert.match(sessions.uncertain, /queue read failed/);
});

test('Creator 2 first saves an empty project history without changing the task audit', async t => {
    const project = await mkdtemp(join(tmpdir(), 'creator-empty-history-'));
    t.after(() => rm(project, { recursive: true, force: true }));
    const original = creator2Build.readNative(project, 0);
    await mkdir(join(project, 'local'));
    const profile = join(project, 'local', 'builder.json');
    await writeFile(profile, JSON.stringify({ buildHistory: [], buildRunNextId: 1 }));
    assert.deepEqual(creator2Build.readNative(project, 0), original);
    await writeFile(profile, JSON.stringify({ buildHistory: [], buildRunNextId: 2 }));
    assert.notDeepEqual(creator2Build.readNative(project, 0), original);
});

for (const scenario of ['oldest', 'middle', 'changed retained', 'API disagrees']) {
    test('Creator 2 reconciles a full native build history: ' + scenario, async t => {
        const project = await realpath(await mkdtemp(join(tmpdir(), 'creator-history-retention-')));
        t.after(() => rm(project, { recursive: true, force: true }));
        const output = join(project, 'build', platform.platformId);
        await mkdir(output, { recursive: true });
        await mkdir(join(project, 'local'));
        const profile = join(project, 'local', 'builder.json');
        const task = (taskId, taskPlatform = platform.platformId) => ({ taskId, status: 'success', platform: taskPlatform,
            distPath: 'build/' + taskPlatform });
        const history = Array.from({ length: 50 }, (_, index) => ({ id: 50 - index, targets: [task('old-' + index)] }));
        history.at(-1).targets.push(task('old-linked', 'openpaas'));
        const newest = { id: 51, targets: [task('new-native-task')] };
        const retained = structuredClone(history);
        retained.splice(scenario === 'middle' ? 20 : 49, 1);
        if (scenario === 'changed retained') retained[0].targets[0].distPath = 'build/changed';
        const after = [newest, ...retained];
        let apiHistory = history;
        const saveHistory = (groups, buildRunNextId) => writeFile(profile, JSON.stringify({ buildHistory: groups, buildRunNextId }));
        await saveHistory(history, 51);
        let submissions = 0;
        const button = {
            filter() { return this; },
            count: async () => 1, isVisible: async () => true, isEnabled: async () => true,
            async click() {
                submissions++;
                await saveHistory(after, 52);
                apiHistory = scenario === 'API disagrees' ? [newest, ...history] : after;
                await writeFile(join(output, 'index.html'), '<title>new build</title>');
            },
        };
        const root = { childFrames: () => [], locator: selector => selector.includes('input[id]')
            ? { evaluateAll: async () => ({ fields: [{ id: 'marker', label: 'ignored' }] }) }
            : button };
        const builder = {
            getSupportedPlatforms: async () => [platform.platformId],
            getPlatformBuildSchema: async () => ({ common: { properties: {} }, platformOptions: { properties: {} } }),
            preferences: { get: async () => ({ 'local.buildScriptsOnly': false, 'local.buildPath': 'build' }) },
        };
        const report = await observation.observeBuilder({
            host: { version: '2.4.12', os: 'darwin', projectPath: project,
                builderUiVersion: 'fixture', builderWebVersion: 'fixture' }, builder,
            view: { root, page: { frames: () => [{ evaluate: async () => ({ invalid: [] }) }] } },
            readCatalog: async () => ({ catalog: { categories: [{ id: platform.categoryId }],
                platforms: [{ id: platform.platformId, categoryId: platform.categoryId, title: 'Web' }] } }),
            readQueue: async () => ({ free: true, tasks: apiHistory.flatMap(group => group.targets.map(task => ({
                id: task.taskId, builderPlatform: task.platform, state: task.status,
            }))) }),
            readNative: count => creator2Build.readNative(project, count),
            createNavigationAdapter: () => ({
                root, navigation: async () => ({ route: 'form', category: platform.categoryId, title: 'Web' }),
                platformId: entry => entry.id, isForm: (state, card) => state.title === card.label,
                bindForm: async () => ({ status: 'read', fields: [] }), buildControl: () => button,
            }),
            selections: [{ platform, steps: [] }], run: { id: 'full-history' },
            build: creator2Build.createBuildSession(project, builder),
        });
        const result = report.execution?.cases[0];
        assert.equal(submissions, 1, report.error || result?.reason);
        if (scenario === 'oldest') {
            assert.equal(report.status, 'passed', result.reason);
            assert.equal(report.tasks.idle, true);
            assert.deepEqual(report.tasks.newNativeIds, ['new-native-task']);
            assert.equal(result.task.id, 'new-native-task');
            assert.equal(result.artifactCheck.status, 'passed');
        } else {
            assert.equal(result.outcome, 'unknown');
            assert.equal(result.reason, 'BUILD_TASK_SET_CHANGED');
        }
    });
}

for (const scenario of ['overwrite','first-failed','stop','unknown','missing-evidence']) {
    test('group execution preserves identities and evidence: '+scenario, async t => {
        const root=await mkdtemp(join(tmpdir(),'creator-group-'));
        t.after(()=>rm(root,{recursive:true,force:true}));
        const project=await realpath(root);
        const outputPath=join(project,'build','web-desktop'), file=join(outputPath,'index.html');
        await mkdir(outputPath,{recursive:true});
        const abort=new AbortController(), dispatches=[];
        const target={version:'3.8.7',projectPath:project,platformIds:['web-desktop']};
        const factory=({cases:[selection]}) => async (_session,{onProgress}) => {
            const n=dispatches.length+1, id=String(n), values=Object.fromEntries(selection.steps.map(s=>[s.purpose,s.target]));
            dispatches.push(values.md5);
            onProgress({ platformId:'web-desktop', state:'running', taskId:id, fraction:0.5 });
            if (scenario==='unknown') return { identity, buildSubmitted:null, tasks:{idle:false},
                execution:{cases:[{platform,outcome:'unknown',reason:'提交待确认'}]} };
            const bytes=Buffer.from('group output '+id);
            if (scenario!=='missing-evidence') await writeFile(file,bytes);
            const saved={md5Cache:values.md5,[width]:960};
            if (scenario==='stop') abort.abort();
            if (scenario==='first-failed' && n===1) return { identity, status:'partial', buildSubmitted:true, tasks:{idle:true},
                execution:{cases:[{ platform,outcome:'failed',reason:'BUILD_TASK_FAILED',task:{id,state:'failed',outputPath,parameters:saved},
                    configuration:{saved} }]} };
            return { identity, status:'passed', buildSubmitted:true, tasks:{idle:true}, execution:{cases:[{
                platform,outcome:'passed',task:{id,state:'success',outputPath,parameters:saved},configuration:{saved},
                artifactCheck:{status:'passed',path:file,size:bytes.length},
            }]} };
        };
        const plan=preparePreview(grouped(),target,factory), task=newTask(plan,'0.1.0'), artifacts=[];
        await executeGroups({task,abort,directory:join(project,'archive')},plan,{},artifacts,()=>{});
        assert.deepEqual(task.groups.map(g=>g.title),['对照','基线']);
        assert.deepEqual(task.groups[0].nativeTasks.map(t=>t.id),['1']);
        if (scenario==='overwrite') {
            assert.deepEqual(dispatches,[true,false]);assert.equal(task.outcome,'passed');
            assert.deepEqual(task.items.map(i=>i.groupId), ['control','control','base']);
            for (const [idx,g] of task.groups.entries()) {
                const evidence = g.evidence.find(e=>e.path.endsWith('index.html'));
                const archived=JSON.parse(await readFile(join(project,'archive','groups',g.groupId,'builder-result.json'),'utf8'));
                const bytes=await readFile(join(project,'archive',evidence.path));
                assert.equal(bytes.toString(),'group output '+(idx+1));
                assert.equal(archived.entrySnapshot.sha256,createHash('sha256').update(bytes).digest('hex'));
                assert.equal(archived.entrySnapshot.originalPath,file);
                assert.equal(archived.groupId,g.groupId);
            }
            assert.deepEqual(task.items[0].checks.map(c=>c.actual),[true,true]);
            assert.deepEqual(task.items[1].checks.map(c=>c.actual),[960,960]);
        } else if (scenario==='first-failed') {
            assert.deepEqual(dispatches,[true,false]); assert.equal(task.outcome,'failed');
            assert.deepEqual(task.groups.map(g=>g.status),['failed','passed']);
            assert.equal(task.items[0].checks[0].status,'passed');
            assert.equal(task.groups[0].nativeTasks[0].state,'failed');
        } else {
            assert.deepEqual(dispatches,[true]);assert.equal(task.groups[1].status,'skipped');
            assert.equal(task.items.at(-1).status,'skipped');
            assert.equal(task.outcome, {stop:'stopped',unknown:'unknown','missing-evidence':'failed'}[scenario]);
            if(scenario==='missing-evidence') assert.equal(task.groups[0].nativeTasks[0].state,'success');
        }
    });
}

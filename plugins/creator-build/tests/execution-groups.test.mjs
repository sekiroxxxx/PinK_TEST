import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { definitionFor, preparePreview } from '../plugin/cases.mjs';
import { newTask } from '../plugin/results.mjs';
import { executeGroups } from '../plugin/group-execution.mjs';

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

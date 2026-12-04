import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPlugin } from '../plugin/index.mjs';

async function fixture(t, { fail, hold = false, cleanup = 'wait' } = {}) {
    const dir = await mkdtemp(join(tmpdir(), 'creator-queue-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const items = [], calls = [];
    for (const [i, version] of ['3.8.7', '2.4.12'].entries()) {
        const projectPath = join(dir, 'project' + i);
        await mkdir(join(projectPath, 'assets'), { recursive: true });
        await writeFile(join(projectPath, i ? 'project.json' : 'package.json'), JSON.stringify(i ? {version} : {creator:{version}}));
        items.push({ versionItemId: i ? 'B' : 'A', version, projectPath, creatorPath: dir, launchMode: i ? 'direct' : 'dashboard',
            ...(i ? {} : { dashboardPath: dir }), cleanup: i ? 'close' : cleanup });
    }
    const gate = Promise.withResolvers(), starting = Promise.withResolvers();
    const sessions = {
        async openVersionItem(item, taskId, emit) {
            const id = item.versionItemId;
            const data = { taskId, versionItemId: id, actualVersion: item.version, projectPath: item.projectPath,
                pid: id === 'A' ? 321 : 654, processState: 'running' };
            const set = state => { data.state = state; calls.push(id + ':' + state); emit({ ...data }); return { ...data }; };
            set('starting');
            if (id === 'A') {
                starting.resolve();
                if (hold) await gate.promise;
                if (fail === 'launch') throw Object.assign(new Error('启动归属不明'), { outcome: 'unknown' });
            }
            set('connected');
            return { status: () => ({ ...data }), disconnect: async () => set('disconnected'), connect: async () => set('connected'),
                close: async () => { data.processState = 'closed'; return set('closed'); },
                handoff: async () => {
                    if (fail === 'handoff') throw Object.assign(new Error('交接待确认'), { outcome: 'unknown' });
                    return set('handed-off');
                } };
        },
        async finishDashboard() { return { state: this.keepDashboard ? 'disconnected' : 'closed' }; }, async shutdown() {},
    };
    const context = { outputDirectory: join(dir,'tasks') }, plugin = createPlugin(context,{ sessions });
    const request = { requestId: 'request', chainId: 'connect', target: { versionItems: items }, title: '双版本接入',
        collection: { id: 'set', title: '接入', pluginId: 'creator-build', chainId: 'connect', revision: '1', cases: [] } };
    const preview = await plugin.preview(request);
    assert.equal(preview.canStart,true); assert.equal(preview.plannedSubmissions,0); assert.deepEqual(calls,[]);
    const task = await plugin.start(preview.id);
    const detail = () => plugin.detail(task.id);
    async function until(check) {
        for (let i=0;i<250;i++) { const d=await detail(); if (check(d)) return d; await new Promise(r=>setTimeout(r,10)); }
        assert.fail('queue state not reached: '+JSON.stringify(await detail()));
    }
    const act = (actionId,targetId,requestId = actionId + targetId) => plugin.taskAction(task.id,{requestId,actionId,targetId});
    return { context,plugin,sessions,task,request,gate,starting,detail,until,act,calls };
}

test('takeover during A startup pauses B until an item-bound, single-use continue; archived controls expire', async t => {
    const f=await fixture(t,{hold:true,cleanup:'close'});
    await f.starting.promise;
    await f.act('handoff','A');
    await f.act('handoff','A');
    assert.deepEqual((await f.detail()).actions,[]);
    await assert.rejects(f.plugin.prepareCases({chainId:'build',target:{}}),/正在准备/);
    assert.ok(!f.calls.includes('B:starting'));
    f.gate.resolve();
    const paused=await f.until(d=>d.actions?.some(a=>a.id==='continue'));
    assert.equal(paused.task.actualTarget.versionItems[0].cleanupState,'handed-off');
    assert.equal(paused.task.actualTarget.versionItems[1].state,'pending');
    await assert.rejects(f.act('close','A'),/不可用/);
    await assert.rejects(f.act('continue','B'),/不可用/);
    await f.act('continue','A');
    await f.act('continue','A');
    const done=await f.until(d=>d.record);
    assert.equal(done.task.outcome,'passed');
    assert.equal(done.task.actualTarget.versionItems[1].cleanupState,'closed');
    assert.equal(f.calls.filter(c=>c==='B:starting').length,1);
    assert.equal(f.calls.filter(c=>c==='A:handed-off').length,1);
    assert.ok(!f.calls.includes('A:closed'));
    await f.plugin.shutdown();
    const fresh=createPlugin(f.context);
    const archived=await fresh.detail(f.task.id);
    assert.equal(archived.actions,undefined);
    await assert.rejects(fresh.taskAction(f.task.id,{requestId:'other',actionId:'continue',targetId:'A'}),/控制权/);
    assert.equal(archived.record.preview.plannedSubmissions,0);
    assert.equal(archived.task.targetQueue.itemIdKey,'versionItemId');
    await fresh.shutdown();
});

test('disconnect, reconnect and stop while paused retain A and skip B',async t=>{
    const f=await fixture(t);
    await f.until(d=>d.actions?.some(a=>a.id==='disconnect'));
    await f.act('disconnect','A');
    await f.until(d=>d.actions?.some(a=>a.id==='reconnect'));
    await f.act('reconnect','A');
    await f.until(d=>d.actions?.some(a=>a.id==='disconnect'));
    await f.act('handoff','A');
    await f.until(d=>d.actions?.some(a=>a.id==='continue'));
    await f.plugin.stop(f.task.id);
    const {task}=await f.until(d=>d.record);
    assert.equal(task.outcome,'stopped');assert.equal(task.actualTarget.versionItems[1].state,'skipped');
    assert.ok(!f.calls.includes('B:starting'));await f.plugin.shutdown();
});

for(const fail of ['launch','handoff']) test('uncertain '+fail+' keeps later versions undispatched',async t=>{
    const f=await fixture(t,{fail,cleanup:'handoff'});
    const done=await f.until(d=>d.record);
    assert.equal(done.task.lifecycle,'unknown');assert.equal(done.task.actualTarget.versionItems[1].state,'skipped');
    assert.ok(!f.calls.includes('B:starting'));assert.ok(!f.calls.includes('A:closed'));await f.plugin.shutdown();
});

test('stop requested during launch settles that window and never starts the next version', async t => {
    const f = await fixture(t, { hold: true });
    await f.starting.promise;
    await f.plugin.stop(f.task.id);
    f.gate.resolve();
    const { task } = await f.until(d => d.record);
    assert.equal(task.outcome, 'stopped');
    assert.equal(task.actualTarget.versionItems[0].cleanupState, 'handed-off');
    assert.equal(task.actualTarget.versionItems[1].state, 'skipped');
    assert.ok(!f.calls.includes('B:starting'));
    await f.plugin.shutdown();
});

test('a still-owned build session is reverified before its facts are associated with a new connection item', async () => {
    const { WorkbenchSession } = await import('../plugin/session.mjs');
    let launches = 0, probes = 0, state = 'connected';
    const sessions = new WorkbenchSession({ direct: async input => {
        launches++;
        const status = () => ({ taskId: input.taskId, versionItemId: input.versionItemId, requestedVersion: input.version,
            actualVersion: input.version, projectPath: input.projectPath, state, pid: 123, processState: 'running' });
        return { status, async connect() { probes++; state = 'connected'; },
            async disconnect() { state = 'disconnected'; return status(); }, async handoff() { state = 'handed-off'; return status(); } };
    } });
    const target = { launchMode:'direct',creatorPath:'/creator',version:'3.8.7',projectPath:'/project' };
    await sessions.acquire(target,'old-task');
    await sessions.release();
    const events = [];
    const received = await sessions.openVersionItem({ ...target, versionItemId:'new-version' },'new-task', e=>events.push(e));
    assert.equal(probes,1); assert.equal(launches,1);
    for (const snap of [...events,received.status(),await received.handoff()]) {
        assert.equal(snap.taskId,'new-task'); assert.equal(snap.versionItemId,'new-version');
    }
    assert.equal(sessions.session,undefined);
    await sessions.shutdown();
});

test('preview rejects duplicate version items and existing template destinations without launching', async t => {
    const f = await fixture(t, { hold:true });
    await f.starting.promise;
    const duplicate = structuredClone(f.request);
    duplicate.target.versionItems[1].versionItemId = 'A';
    assert.match((await f.plugin.preview(duplicate)).reason,/编号/);
    const template = structuredClone(f.request);
    template.target.versionItems[0].template='hello-world';
    assert.match((await f.plugin.preview(template)).reason,/路径已存在/);
    assert.equal(f.calls.length,1);
    await f.plugin.stop(f.task.id); f.gate.resolve(); await f.plugin.shutdown();
});

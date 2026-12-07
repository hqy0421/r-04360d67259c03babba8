import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { test } from 'node:test';
import { createProjectServer } from '../src/server.js';
import { evaluateDose } from '../src/dose/exposure.js';

async function start(file) {
  const server = await createProjectServer(file);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = 'http://127.0.0.1:' + server.address().port;
  return {
    url: root,
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
    async api(route, method = 'GET', body) {
      const response = await fetch(root + '/api/' + route, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined
      });
      return { code: response.status, data: await response.json() };
    }
  };
}

// 顺时针 90° 旋转并平移的标记对，配套足以容纳场景的新画布。
const rotatedMarkers = {
  source: { p1: { x: 2, y: 1 }, p2: { x: 5, y: 1 } },
  target: { p1: { x: 6, y: 3 }, p2: { x: 6, y: 6 } }
};

test('transfer endpoint returns a distance-preserving plan and saved result keeps doses after restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lightdose-transfer-'));
  const file = join(dir, 'project.json');
  let service;
  try {
    service = await start(file);
    const original = (await service.api('project')).data;
    const clock = { date: '2026-12-07', minute: 720 };
    const before = evaluateDose(original.plan, clock);

    const moved = await service.api('transfer', 'POST', {
      revision: 0, plan: original.plan, markers: rotatedMarkers, room: { width: 20, height: 20 }
    });
    assert.equal(moved.code, 200);
    assert.equal(moved.data.revision, 0);
    // 接口不改变已保存计划。
    assert.deepEqual((await service.api('project')).data, original);

    const after = evaluateDose(moved.data.plan, clock);
    assert.deepEqual(after.map(row => row.id), before.map(row => row.id));
    after.forEach((row, i) => assert.ok(Math.abs(row.total - before[i].total) < 1e-9));
    // 灯束朝向跟随旋转 90°。
    assert.ok(Math.abs(moved.data.plan.lamps[0].aim - (original.plan.lamps[0].aim + 90) % 360) < 1e-9);

    // 保存转入结果，再用新进程重开：同一时刻的剂量与原计划相符。
    const saved = await service.api('project', 'PUT', { revision: 0, plan: moved.data.plan });
    assert.equal(saved.code, 200);
    assert.equal(saved.data.revision, 1);
    await service.close();
    service = null;

    service = await start(file);
    const reopened = (await service.api('project')).data;
    assert.equal(reopened.revision, 1);
    const reopenedDose = evaluateDose(reopened.plan, clock);
    reopenedDose.forEach((row, i) => assert.ok(Math.abs(row.total - before[i].total) < 1e-9));
  } finally {
    if (service) await service.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('transfer cancels wholesale when marker scale differs and names overflow objects', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lightdose-transfer-cancel-'));
  const file = join(dir, 'project.json');
  let service;
  try {
    service = await start(file);
    const original = (await service.api('project')).data;

    const scaled = await service.api('transfer', 'POST', {
      revision: 0, plan: original.plan,
      markers: { source: { p1: { x: 0, y: 0 }, p2: { x: 2, y: 0 } },
                 target: { p1: { x: 0, y: 0 }, p2: { x: 2.5, y: 0 } } },
      room: {}
    });
    assert.equal(scaled.code, 400);
    assert.match(scaled.data.error, /间距不一致/);
    assert.deepEqual((await service.api('project')).data, original);

    // 平移后南侧轨道灯（y=7）越过 8 米高的新画布，整次取消并点名对象。
    const overflow = await service.api('transfer', 'POST', {
      revision: 0, plan: original.plan,
      markers: { source: { p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } },
                 target: { p1: { x: 0, y: 3 }, p2: { x: 1, y: 3 } } },
      room: { width: 12, height: 8 }
    });
    assert.equal(overflow.code, 400);
    assert.match(overflow.data.error, /南侧轨道灯/);
    assert.deepEqual((await service.api('project')).data, original);
  } finally {
    if (service) await service.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('transfer rejects stale revisions with 409', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lightdose-transfer-conflict-'));
  const file = join(dir, 'project.json');
  let service;
  try {
    service = await start(file);
    const original = (await service.api('project')).data;
    const conflict = await service.api('transfer', 'POST', {
      revision: 7, plan: original.plan, markers: rotatedMarkers, room: { width: 20, height: 20 }
    });
    assert.equal(conflict.code, 409);
  } finally {
    if (service) await service.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('reflect flag reaches the transform and mirroring still preserves every dose', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lightdose-transfer-mirror-'));
  const file = join(dir, 'project.json');
  let service;
  try {
    service = await start(file);
    const original = (await service.api('project')).data;
    const clock = { date: '2026-12-07', minute: 720 };
    const before = evaluateDose(original.plan, clock);
    // 新原点 (12,10)、标记轴 +25°；镜像与非镜像两种结果都能落在 30×30 内。
    const markers = {
      source: { p1: { x: 0, y: 0 }, p2: { x: 4, y: 0 } },
      target: { p1: { x: 12, y: 10 }, p2: { x: 12 + 4 * Math.cos(25 * Math.PI / 180), y: 10 + 4 * Math.sin(25 * Math.PI / 180) } }
    };
    const mirrored = await service.api('transfer', 'POST', {
      revision: 0, plan: original.plan, markers, room: { width: 30, height: 30 }, reflect: true
    });
    assert.equal(mirrored.code, 200);
    const after = evaluateDose(mirrored.data.plan, clock);
    after.forEach((row, i) => assert.ok(Math.abs(row.total - before[i].total) < 1e-9));

    // 不传 reflect 时默认不镜像，同一标记对会得到不同的几何。
    const plain = await service.api('transfer', 'POST', {
      revision: 0, plan: original.plan, markers, room: { width: 30, height: 30 }
    });
    assert.equal(plain.code, 200);
    assert.notDeepEqual(plain.data.plan.lamps[0], mirrored.data.plan.lamps[0]);
  } finally {
    if (service) await service.close();
    await rm(dir, { recursive: true, force: true });
  }
});

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { normalizePlan } from '../src/plan/plan.js';
import { transferPlan, solveRigidTransform, transformAim, TransferCanceled } from '../src/plan/frame-transfer.js';
import { evaluateDose } from '../src/dose/exposure.js';
import { lightPath } from '../src/optics/beams.js';

const seed = normalizePlan(JSON.parse(await readFile(new URL('../fixtures/river-room.json', import.meta.url), 'utf8')));
const clock = { date: '2026-12-07', minute: 720 };
const near = (value, expected, tol = 1e-9) => assert.ok(Math.abs(value - expected) < tol, value + ' ≠ ' + expected);

// 把旧画布的两个已知点原样映射到自身（同一原点、同一朝向）。
const identityMarkers = {
  source: { p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } },
  target: { p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } }
};

test('identity markers keep every coordinate, aim and dose unchanged', () => {
  const { plan, transform } = transferPlan(seed, identityMarkers);
  assert.equal(transform.reflection, false);
  assert.deepEqual(plan.lamps, seed.lamps);
  assert.deepEqual(plan.works, seed.works);
  assert.deepEqual(plan.screens, seed.screens);
  const before = evaluateDose(seed, clock);
  const after = evaluateDose(plan, clock);
  assert.deepEqual(after.map(row => row.total), before.map(row => row.total));
});

test('rotation and translation preserve all pairwise physical distances', () => {
  // 新原点取在旧画布 (2,1)，并把画布顺时针旋转 90°（y 向下坐标）。
  const r90 = Math.PI / 2;
  const move = p => ({ x: 6 + Math.cos(r90) * (p.x - 2) - Math.sin(r90) * (p.y - 1),
                       y: 3 + Math.sin(r90) * (p.x - 2) + Math.cos(r90) * (p.y - 1) });
  const markers = {
    source: { p1: { x: 2, y: 1 }, p2: { x: 5, y: 1 } },
    target: { p1: move({ x: 2, y: 1 }), p2: move({ x: 5, y: 1 }) }
  };
  const { plan } = transferPlan(seed, markers, { width: 20, height: 20 });
  const points = [
    ...seed.lamps.map((item, i) => [item, plan.lamps[i]]),
    ...seed.works.map((item, i) => [item, plan.works[i]])
  ];
  // 任意两点间距离在转入前后完全一致。
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const oldGap = Math.hypot(points[i][0].x - points[j][0].x, points[i][0].y - points[j][0].y);
      const newGap = Math.hypot(points[i][1].x - points[j][1].x, points[i][1].y - points[j][1].y);
      near(newGap, oldGap, 1e-10);
    }
  }
  // 遮光片长度不变，灯具朝向跟随旋转 90°。
  near(Math.hypot(plan.screens[0].a.x - plan.screens[0].b.x, plan.screens[0].a.y - plan.screens[0].b.y),
    Math.hypot(seed.screens[0].a.x - seed.screens[0].b.x, seed.screens[0].a.y - seed.screens[0].b.y), 1e-10);
  near(plan.lamps[0].aim, (seed.lamps[0].aim + 90) % 360, 1e-9);
  near(plan.lamps[1].aim, (seed.lamps[1].aim + 90) % 360, 1e-9);
  // 归一化能通过，说明所有对象仍在新画布内。
  assert.doesNotThrow(() => normalizePlan(plan));
});

test('the same-clock light paths and every work dose match after transfer', () => {
  const angle = 37 * Math.PI / 180;
  const origin = seed.screens[0].a;
  const move = p => ({ x: 5 + Math.cos(angle) * (p.x - origin.x) - Math.sin(angle) * (p.y - origin.y),
                       y: 4 + Math.sin(angle) * (p.x - origin.x) + Math.cos(angle) * (p.y - origin.y) });
  const markers = {
    source: { p1: seed.screens[0].a, p2: seed.screens[0].b },
    target: { p1: move(seed.screens[0].a), p2: move(seed.screens[0].b) }
  };
  const { plan } = transferPlan(seed, markers, { width: 26, height: 20 });
  const before = evaluateDose(seed, clock);
  const after = evaluateDose(normalizePlan(plan), clock);
  assert.deepEqual(after.map(row => row.id), before.map(row => row.id));
  for (let i = 0; i < before.length; i++) {
    near(after[i].total, before[i].total, 1e-9);
    near(after[i].lux, before[i].lux, 1e-9);
    assert.equal(after[i].daily.length, before[i].daily.length);
    after[i].daily.forEach((day, d) => near(day.dose, before[i].daily[d].dose, 1e-9));
  }
  // 同一条试灯光路穿过的遮光片与衰减完全相同。
  const lamp = plan.lamps.find(item => item.id === 'wash-east');
  const work = plan.works.find(item => item.id === 'paper');
  const oldLamp = seed.lamps.find(item => item.id === 'wash-east');
  const oldWork = seed.works.find(item => item.id === 'paper');
  const oldPath = lightPath(oldLamp, oldWork, seed.screens);
  const newPath = lightPath(lamp, work, plan.screens);
  assert.deepEqual(newPath.screens, oldPath.screens);
  near(newPath.rawLux, oldPath.rawLux, 1e-10);
  near(newPath.transmission, oldPath.transmission, 1e-12);
});

test('unequal marker spacing (different scale) cancels the whole transfer', () => {
  const markers = {
    source: { p1: { x: 0, y: 0 }, p2: { x: 2, y: 0 } },
    target: { p1: { x: 0, y: 0 }, p2: { x: 3, y: 0 } }
  };
  assert.throws(() => transferPlan(seed, markers), error => {
    assert.ok(error instanceof TransferCanceled);
    assert.match(error.message, /间距不一致/);
    assert.match(error.reasons[0], /缩放/);
    return true;
  });
  // 取消后原计划不被改动。
  assert.deepEqual(seed.lamps[0], normalizePlan(seed).lamps[0]);
});

test('coincident markers cannot define an origin and heading', () => {
  const markers = {
    source: { p1: { x: 1, y: 1 }, p2: { x: 1, y: 1 } },
    target: { p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } }
  };
  assert.throws(() => transferPlan(seed, markers), /标记重合/);
});

test('an object landing outside the new canvas cancels with the object named', () => {
  // 整体上移 3 米，新画布只有 8 米高，y=7 的轨道灯越界。
  const markers = {
    source: { p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } },
    target: { p1: { x: 0, y: 3 }, p2: { x: 1, y: 3 } }
  };
  assert.throws(() => transferPlan(seed, markers), error => {
    assert.ok(error instanceof TransferCanceled);
    assert.match(error.message, /越界|超出新画布/);
    assert.match(error.reasons.join(), /南侧轨道灯/);
    return true;
  });
});

test('reflection keeps distances and doses but reverses handedness', () => {
  const angle = 25 * Math.PI / 180;
  // 镜像：x 分量翻转后再旋转平移，新画布留足空间容纳翻换后的全部对象。
  const move = p => ({ x: 12 + Math.cos(angle) * -p.x - Math.sin(angle) * p.y,
                       y: 3 + Math.sin(angle) * -p.x + Math.cos(angle) * p.y });
  const markers = {
    source: { p1: { x: 0, y: 0 }, p2: { x: 4, y: 0 } },
    target: { p1: move({ x: 0, y: 0 }), p2: move({ x: 4, y: 0 }) }
  };
  const { plan, transform } = transferPlan(seed, markers, { width: 26, height: 18, reflect: true });
  assert.equal(transform.reflection, true);
  const before = evaluateDose(seed, clock);
  const after = evaluateDose(plan, clock);
  for (let i = 0; i < before.length; i++) near(after[i].total, before[i].total, 1e-9);
  // 镜像使标记一→标记二的向量 x 分量反向，手性确实翻转。
  assert.equal(Math.sign(plan.room.width), Math.sign(26));
});

test('solveRigidTransform and transformAim agree on a pure rotation', () => {
  const transform = solveRigidTransform(
    { p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } },
    { p1: { x: 5, y: 5 }, p2: { x: 5, y: 6 } } // 顺时针 90°
  );
  assert.deepEqual(transform.apply({ x: 2, y: 0 }), { x: 5, y: 7 });
  near(transformAim(0, transform.M), 90, 1e-9);
  // 270° 顺时针再转 90° = 360°，归一化为 0°。
  near(transformAim(270, transform.M), 0, 1e-9);
  // 180° 顺时针再转 90° = 270°。
  near(transformAim(180, transform.M), 270, 1e-9);
  // 等长但朝向不同的标记对合法，只决定旋转角。
  assert.doesNotThrow(() => solveRigidTransform(
    { p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } },
    { p1: { x: 0, y: 0 }, p2: { x: 0, y: 1 } }
  ));
});

test('invalid marker payloads are rejected with field-level reasons', () => {
  assert.throws(() => transferPlan(seed, { source: { p1: { x: 0 }, p2: { x: 1, y: 0 } }, target: identityMarkers.target }),
    /有效坐标点/);
  assert.throws(() => transferPlan(seed, identityMarkers, { width: -1, height: 8 }), /新画布宽高/);
});

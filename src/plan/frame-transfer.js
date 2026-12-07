// 坐标画布转入：由两组对应标记解算保距刚体变换（平移、旋转，可选镜像），
// 把灯位、光束方向、展品与遮光片从旧画布搬到新画布。
// 标记间距不一致（含比例差异）或有对象越界时整次取消，并在 reasons 中列出原因。

// 标记间距在 1 微米（1e-6 米）内视为等距；点位越界也留同样的容差。
const MARKER_TOLERANCE = 1e-6;
const DEGREE_TOLERANCE = 1e-9;

export class TransferCanceled extends Error {
  constructor(reasons) {
    super('坐标转入已取消：' + reasons.join('；'));
    this.name = 'TransferCanceled';
    this.reasons = reasons;
  }
}

function finitePoint(value, name, reasons) {
  if (!value || !Number.isFinite(value.x) || !Number.isFinite(value.y)) {
    reasons.push(name + '必须是含 x、y 的有效坐标点');
    return null;
  }
  return { x: value.x, y: value.y };
}

// 由 u1→v1、u2→v2 两组对应点解算 x' = M·x + t。
// 两组标记各自的间距相等时，M 是正交矩阵（旋转或旋转加镜像），变换严格保距。
export function solveRigidTransform(source, target, reflect = false) {
  const reasons = [];
  const u1 = finitePoint(source?.p1, '旧画布标记一', reasons);
  const u2 = finitePoint(source?.p2, '旧画布标记二', reasons);
  const v1 = finitePoint(target?.p1, '新画布标记一', reasons);
  const v2 = finitePoint(target?.p2, '新画布标记二', reasons);
  if (reasons.length) throw new TransferCanceled(reasons);

  const dux = u2.x - u1.x;
  const duy = u2.y - u1.y;
  const dvx = v2.x - v1.x;
  const dvy = v2.y - v1.y;
  const sourceLength = Math.hypot(dux, duy);
  const targetLength = Math.hypot(dvx, dvy);
  if (sourceLength < MARKER_TOLERANCE) {
    throw new TransferCanceled(['旧画布的两个标记重合，无法确定绘图原点与朝向']);
  }
  if (targetLength < MARKER_TOLERANCE) {
    throw new TransferCanceled(['新画布的两个标记重合，无法确定绘图原点与朝向']);
  }
  const gap = Math.abs(targetLength - sourceLength);
  if (gap > MARKER_TOLERANCE) {
    throw new TransferCanceled([
      '两组标记间距不一致（旧 ' + sourceLength.toFixed(6) + ' m，新 ' +
      targetLength.toFixed(6) + ' m，差 ' + gap.toFixed(6) + ' m），存在缩放，原物理距离无法保持'
    ]);
  }

  // 用归一化基向量重建正交矩阵，使数值层面也不含任何缩放分量。
  const ux = dux / sourceLength;
  const uy = duy / sourceLength;
  const vx = dvx / targetLength;
  const vy = dvy / targetLength;
  // 旧基第一轴 e1=(ux,uy)，其左侧法向量 e2=(-uy,ux)（y 向下的屏幕坐标）。
  // 新基第一轴 f1=(vx,vy)，第二轴 f2 为其法向量；reflect=true 时第二轴取反，对应翻换（镜像）。
  const fx = reflect ? vy : -vy;
  const fy = reflect ? -vx : vx;
  // 线性映射 M·e1=f1、M·e2=f2，其中 e1=(ux,uy)、e2=(-uy,ux)。
  // 标准基下 M 的两列分别为 f1·ux − f2·uy 与 f1·uy + f2·ux，按行写出。
  const M = [
    [vx * ux - fx * uy, vx * uy + fx * ux],
    [vy * ux - fy * uy, vy * uy + fy * ux]
  ];
  const t = { x: v1.x - (M[0][0] * u1.x + M[0][1] * u1.y),
              y: v1.y - (M[1][0] * u1.x + M[1][1] * u1.y) };
  const determinant = M[0][0] * M[1][1] - M[0][1] * M[1][0];
  return {
    M, t,
    reflection: determinant < 0,
    apply(point) {
      return {
        x: M[0][0] * point.x + M[0][1] * point.y + t.x,
        y: M[1][0] * point.x + M[1][1] * point.y + t.y
      };
    }
  };
}

// 顺时针角度制下，单位向量 (cos θ, sin θ) 经同一线性变换后的朝向。
export function transformAim(aimDegrees, M) {
  const theta = aimDegrees * Math.PI / 180;
  const dx = Math.cos(theta);
  const dy = Math.sin(theta);
  const rx = M[0][0] * dx + M[0][1] * dy;
  const ry = M[1][0] * dx + M[1][1] * dy;
  const next = Math.atan2(ry, rx) * 180 / Math.PI;
  if (next < 0 && next > -DEGREE_TOLERANCE) return 0;
  return (next + 360) % 360;
}

function withinRoom(point, room) {
  return point.x >= -MARKER_TOLERANCE && point.x <= room.width + MARKER_TOLERANCE &&
         point.y >= -MARKER_TOLERANCE && point.y <= room.height + MARKER_TOLERANCE;
}

function clampRoom(point, room) {
  return {
    x: Math.min(room.width, Math.max(0, point.x)),
    y: Math.min(room.height, Math.max(0, point.y))
  };
}

// 把整份计划转入新画布。room 缺省时沿用原展厅尺寸；rules、period、ambient、
// 灯具与展品的非几何属性原样保留。返回 { plan, transform }，失败整次取消。
export function transferPlan(plan, marker, options = {}) {
  const reasons = [];
  if (!plan || typeof plan !== 'object') {
    throw new TransferCanceled(['缺少要转入的照明计划']);
  }
  const room = {
    width: Number.isFinite(options.width) ? options.width : plan.room?.width,
    height: Number.isFinite(options.height) ? options.height : plan.room?.height
  };
  if (!Number.isFinite(room.width) || !Number.isFinite(room.height) || room.width <= 0 || room.height <= 0) {
    throw new TransferCanceled(['新画布宽高必须为正数']);
  }
  const transform = solveRigidTransform(marker?.source, marker?.target, options.reflect === true);
  const apply = transform.apply;
  const overflow = [];

  function moved(point, label) {
    const next = apply(point);
    if (!withinRoom(next, room)) overflow.push(label);
    return clampRoom(next, room);
  }

  const lamps = (plan.lamps ?? []).map(lamp => ({
    ...lamp,
    ...moved(lamp, '灯具「' + lamp.label + '」'),
    aim: transformAim(lamp.aim, transform.M)
  }));
  const works = (plan.works ?? []).map(work => ({
    ...work,
    ...moved(work, '展品「' + work.label + '」')
  }));
  const screens = (plan.screens ?? []).map(screen => ({
    ...screen,
    a: moved(screen.a, '遮光片「' + screen.label + '」端点 A'),
    b: moved(screen.b, '遮光片「' + screen.label + '」端点 B')
  }));

  if (overflow.length) {
    throw new TransferCanceled(['翻换后有对象超出新画布边界：' + overflow.join('、')]);
  }

  const nextPlan = structuredClone(plan);
  nextPlan.room = { width: room.width, height: room.height };
  nextPlan.lamps = lamps;
  nextPlan.works = works;
  nextPlan.screens = screens;
  return { plan: nextPlan, transform };
}

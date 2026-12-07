import { banner, button, el, input } from './field-controls.js';

// 坐标转入对话框：收集两组对应标记与新画布尺寸，调用 /api/transfer 求保距刚体变换。
// 比例不符或翻换后越界时服务端整次取消，这里原样展示原因且不动草稿。
function pointFields(prefix, value) {
  const x = input('number', value.x, { step: 'any', required: '', 'aria-label': prefix + ' x（米）' });
  const y = input('number', value.y, { step: 'any', required: '', 'aria-label': prefix + ' y（米）' });
  const row = el('label', prefix);
  const pair = el('span', null, { class: 'transfer-point' });
  pair.append(x, y);
  row.append(pair);
  return { x, y, row };
}

function readPoint(fields) {
  const x = fields.x.valueAsNumber;
  const y = fields.y.valueAsNumber;
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('标记坐标必须是数字。');
  return { x, y };
}

export function showTransferDialog(dialog, draft, revision, onApplied) {
  const notice = el('p', null, { role: 'status' });
  const width = input('number', draft.room.width, { min: 3, max: 60, step: 'any', required: '', 'aria-label': '新画布宽度（米）' });
  const height = input('number', draft.room.height, { min: 3, max: 60, step: 'any', required: '', 'aria-label': '新画布高度（米）' });
  const reflect = input('checkbox', false);
  const source1 = pointFields('旧画布标记一', { x: 0, y: 0 });
  const source2 = pointFields('旧画布标记二', { x: 1, y: 0 });
  const target1 = pointFields('新画布标记一', { x: 0, y: 0 });
  const target2 = pointFields('新画布标记二', { x: 1, y: 0 });

  function block(title, ...rows) {
    const card = el('fieldset', null, { class: 'transfer-block' });
    card.append(el('legend', title));
    rows.forEach(row => card.append(row.row ?? row));
    return card;
  }
  const roomRow = el('div', null, { class: 'field-row' });
  roomRow.append(
    (() => { const label = el('label', '新画布宽（m）'); label.append(width); return label; })(),
    (() => { const label = el('label', '新画布高（m）'); label.append(height); return label; })()
  );
  const mirrorRow = el('label', null, { class: 'transfer-check' });
  mirrorRow.append(reflect, el('span', '翻换（镜像）画布朝向'));

  let busy = false;
  const submit = button('转入新画布', null, 'primary');
  submit.type = 'submit';
  const form = el('form');
  form.append(
    el('p', '用两组对应标记确定新绘图原点与朝向。两组标记间距必须相等，否则按缩放处理并整次取消；转入后任何灯位、展品或遮光片越界也会整次取消。', { class: 'transfer-help' }),
    block('旧画布标记（当前坐标系，米）', source1, source2),
    block('新画布标记（目标坐标系，米）', target1, target2),
    roomRow, mirrorRow, notice
  );

  form.onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    submit.disabled = true;
    try {
      const markers = {
        source: { p1: readPoint(source1), p2: readPoint(source2) },
        target: { p1: readPoint(target1), p2: readPoint(target2) }
      };
      const response = await fetch('/api/transfer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          revision, plan: draft, markers,
          room: { width: width.valueAsNumber, height: height.valueAsNumber },
          reflect: reflect.checked
        })
      });
      const data = await response.json();
      if (!response.ok) {
        banner(notice, data.error || '转入失败，草稿未改动。', true);
        return;
      }
      onApplied(data.plan);
      dialog.close();
    } catch (error) {
      banner(notice, error.message, true);
    } finally {
      busy = false;
      submit.disabled = false;
    }
  };

  const actions = el('div', null, { class: 'field-row transfer-actions' });
  actions.append(submit, button('取消', () => dialog.close()));
  form.append(actions);
  const header = el('header');
  header.append(el('h2', '坐标转入新画布'));
  dialog.replaceChildren(header, form);
  if (!dialog.open) dialog.showModal();
}

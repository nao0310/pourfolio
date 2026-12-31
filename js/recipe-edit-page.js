// レシピの作成・編集（4:6メソッドと基本形の雛形つき）
// recipe-edit.html（新しく作る）／ ?id=<レシピのID>（編集する）／ ?copy=<レシピのID>（写して作る、D-191）
import { openDb, addRecipe, updateRecipe, deleteRecipe, getRecipe, listRecipes, listEquipment, getSettings } from './db.js';
import { groupEquipmentByKind, defaultEquipmentIds } from './core/equipment.js';
import {
  TEMPLATE_KINDS,
  TASTES_46,
  STRENGTHS_46,
  POUR_STYLES,
  DEFAULT_RATIO,
  DEFAULT_FLOW_GPS,
  fillPourSecs,
  flowOf,
  newRecipeState,
  recipeToState,
  normalizeRecipeInput,
  applyTemplate,
  scalePoursToWater,
  ratioOf,
  waterFromRatio,
  formatSec,
  templateLabel,
  movePour,
  addPourAtEnd,
  removePour,
  uniqueRecipeName,
  copyRecipeState,
} from './core/recipes.js';
import { parseNumber } from './core/beans.js';
import { doseFromSettings } from './core/inventory.js';
import { $, el, queryParam, showMessage, stepperField } from './ui.js';
import { registerServiceWorker } from './pwa.js';
import { askConfirm } from './confirm-box.js';

const db = openDb();
const form = $('form');
const editId = queryParam('id');
const copyId = editId ? null : queryParam('copy');

let state; // recipeToState / newRecipeState の形
let ratio = DEFAULT_RATIO;
let nameTouched = false; // 名前を自分で入れたら、雛形に合わせた自動の名前をやめる
let grinders = [];
let recipes = []; // 自動の名前が今あるレシピと重ならないように

const valid = (n, lo, hi) => typeof n === 'number' && !Number.isNaN(n) && n >= lo && n <= hi;
const toNum = (v) => (typeof v === 'number' ? v : parseNumber(v));

// ---- 分量の入力欄（±ボタン付き） ----
const dose = stepperField({ id: 'doseG', label: '粉量', unit: 'g', step: 0.5, decimals: 1, min: 1, max: 100, errorFor: 'doseG', onValue: onDose });
const ratioF = stepperField({ id: 'ratio', label: '比率', unit: '倍', step: 0.5, decimals: 1, min: 5, max: 30, onValue: onRatio });
const water = stepperField({ id: 'waterG', label: '湯量', unit: 'g', step: 5, decimals: 1, min: 10, max: 3000, errorFor: 'waterG', onValue: onWater });
const temp = stepperField({ id: 'tempC', label: '湯温', unit: '℃', step: 1, decimals: 1, min: 50, max: 100, errorFor: 'tempC', onValue: (n) => (state.tempC = n) });
const grind = stepperField({
  id: 'grindSetting',
  label: '挽き目',
  step: 1,
  decimals: 2,
  min: -1000,
  max: 1000,
  onValue: (_n, raw) => (state.grindSetting = raw),
});
const flow = stepperField({
  id: 'flowGps',
  label: '目安の流速',
  unit: 'g/秒',
  step: 0.5,
  decimals: 1,
  min: 0.5,
  max: 100,
  hint: '注ぐ量÷流速で、各投の注ぐ秒数を計算します（秒数を手で直した投はそのまま）',
  onValue: onFlow,
});
const target = stepperField({
  id: 'targetTotalSec',
  label: '目標の抽出時間（落ち切りまで）',
  clock: true,
  step: 5,
  min: 10,
  max: 3600,
  start: 180,
  errorFor: 'targetTotalSec',
  onValue: (n, raw) => (state.targetTotalSec = n == null || Number.isNaN(n) ? raw : n),
});
grind.input.placeholder = '目盛り';
target.input.placeholder = '3:00';
$('targetField').append(target.node);
$('flowField').append(flow.node);
$('doseField').append(dose.node);
$('ratioField').append(ratioF.node);
$('waterField').append(water.node);
$('tempField').append(temp.node);
$('grindField').append(grind.node);

/** 分量の欄に今の値を入れる（入力中の欄はそのまま） */
function syncNumbers() {
  dose.set(state.doseG);
  ratioF.set(ratio);
  water.set(state.waterG);
  temp.set(state.tempC);
  flow.set(state.flowGps);
  target.set(state.targetTotalSec);
  $('flowNow').textContent = `${flowNow()}g/秒${state.bloomStir ? '・攪拌する' : ''}`;
}

const flowNow = () => (valid(state.flowGps, 0.5, 100) ? state.flowGps : DEFAULT_FLOW_GPS);

/** 注湯を作り直したあと、手で直した注ぐ秒数を同じ投に戻し、ほかは流速から計算し直す */
function refillSecs(pours, old = state.pours) {
  const kept = pours.map((p, i) =>
    old[i]?.pourSecManual && typeof old[i].pourSec === 'number' ? { ...p, pourSec: old[i].pourSec, pourSecManual: true } : { ...p, pourSecManual: false },
  );
  return fillPourSecs(kept, flowNow());
}

/** 雛形があれば作り直す。なければ注湯を湯量に合わせて比例で直す */
function rebuild({ keepWater = false } = {}) {
  if (state.template) {
    state.template.ratio = ratio;
    const made = applyTemplate(state.template, state.doseG, flowNow());
    if (made) {
      const targetWater = keepWater ? state.waterG : made.waterG;
      state.waterG = targetWater;
      state.pours = refillSecs(keepWater ? scalePoursToWater(made.pours, targetWater) : made.pours);
      state.targetTotalSec = made.targetTotalSec;
    }
  } else if (valid(state.waterG, 10, 3000) && state.pours.length && state.pours.every((p) => toNum(p.toG) > 0)) {
    state.pours = refillSecs(
      scalePoursToWater(
        state.pours.map((p) => ({ ...p, toG: toNum(p.toG) })),
        state.waterG,
      ),
    );
  }
  renderPours();
  syncNumbers();
}

function onFlow(n) {
  if (!valid(n, 0.5, 100)) return;
  state.flowGps = n;
  recalcAutoSecs();
  syncNumbers();
}

/** 手で直していない投の注ぐ秒数を計算し直し、欄に入れる（入力中の欄は作り直さない） */
function recalcAutoSecs() {
  const numeric = state.pours.map((p) => ({ ...p, toG: toNum(p.toG), atSec: typeof p.atSec === 'number' ? p.atSec : null }));
  const filled = fillPourSecs(numeric, flowNow());
  state.pours.forEach((p, i) => {
    if (!p.pourSecManual) p.pourSec = filled[i].pourSec ?? '';
    rows[i]?.sec.set(p.pourSec);
  });
  updateFlows();
}

function onDose(n) {
  if (!valid(n, 0.1, 100)) return;
  state.doseG = n;
  state.waterG = waterFromRatio(n, ratio);
  rebuild();
}
function onRatio(n) {
  if (!valid(n, 1, 50)) return;
  ratio = n;
  if (valid(state.doseG, 0.1, 100)) state.waterG = waterFromRatio(state.doseG, n);
  rebuild();
}
function onWater(n) {
  if (!valid(n, 10, 3000)) return;
  state.waterG = n;
  if (valid(state.doseG, 0.1, 100)) ratio = ratioOf(state.doseG, n);
  rebuild({ keepWater: true });
}

// ---- 雛形 ----
const chipGroup = (box, name, dict, onPick) =>
  box.replaceChildren(
    ...Object.entries(dict).map(([value, label]) =>
      el('label', { class: 'chip' }, el('input', { type: 'radio', name, value, onchange: () => onPick(value) }), el('span', {}, label)),
    ),
  );
const checkRadio = (name, value) => {
  for (const r of form.querySelectorAll(`input[name="${name}"]`)) r.checked = r.value === String(value);
};

chipGroup($('templateChips'), 'template', { ...TEMPLATE_KINDS, basic: '基本形', none: '自分で' }, (v) => {
  if (v === 'none') state.template = null;
  else if (v === '46') state.template = { kind: '46', ratio, taste: 'standard', strength: 'standard' };
  else state.template = { kind: 'basic', ratio, pourCount: 3 };
  if (state.template) rebuild();
  syncTemplate();
});
chipGroup($('tasteChips'), 'taste', TASTES_46, (v) => {
  state.template.taste = v;
  rebuild();
  syncTemplate();
});
chipGroup($('strengthChips'), 'strength', STRENGTHS_46, (v) => {
  state.template.strength = v;
  rebuild();
  syncTemplate();
});
chipGroup($('pourCountChips'), 'pourCount', { 2: '2回', 3: '3回' }, (v) => {
  state.template.pourCount = Number(v);
  rebuild();
  syncTemplate();
});

const TEMPLATE_NOTES = {
  46: '甘め＝1投目を少なめ、明るめ＝1投目を多め。濃いめ＝後半を細かく分けます。45秒ごとに注ぎます',
  basic: '粉量の2倍のお湯で蒸らし、残りを等分して注ぎます',
  none: '注湯を自由に決めます。雛形を選ぶと注湯を作り直します',
};

/** 雛形の選択と、名前の自動入力を今の状態に合わせる */
function syncTemplate() {
  const t = state.template;
  checkRadio('template', t ? t.kind : 'none');
  $('tasteField').hidden = t?.kind !== '46';
  $('strengthField').hidden = t?.kind !== '46';
  $('pourCountField').hidden = t?.kind !== 'basic';
  if (t?.kind === '46') {
    checkRadio('taste', t.taste);
    checkRadio('strength', t.strength);
  }
  if (t?.kind === 'basic') checkRadio('pourCount', t.pourCount);
  $('templateNote').textContent = TEMPLATE_NOTES[t ? t.kind : 'none'];
  // 新しいレシピで名前を打っていなければ、雛形の名前を入れる（「自分で」にしても消さない）
  if (!nameTouched && !editId && !copyId && t) $('name').value = uniqueRecipeName(templateLabel(t), recipes);
}

$('name').addEventListener('input', () => (nameTouched = true));

// ---- 注湯（1投1行。押した投だけ開いて直す） ----
let rows = []; // 各投の部品 { details, at, to, add, flow, time, toG, sec }

/** 注湯を手で直した：雛形とのつながりを外す（D-031） */
function detachTemplate() {
  if (!state.template) return;
  state.template = null;
  syncTemplate();
  $('templateNote').textContent = '注湯を手で直したので、雛形との連動を外しました';
}

/** 目標の時間も、注湯が動いた分だけずらす */
function moveTarget(deltaSec) {
  if (deltaSec && typeof state.targetTotalSec === 'number') state.targetTotalSec = Math.max(10, state.targetTotalSec + deltaSec);
}

function pourRow(p, i) {
  const nth = `${i + 1}投目`;
  const isLast = i === state.pours.length - 1;
  const row = {
    at: el('span', { class: 'pour-at num' }),
    to: el('span', { class: 'pour-to num' }),
    add: el('span', { class: 'pour-add muted num' }),
    flow: el('span', { class: 'muted flow num' }),
  };
  row.time = stepperField({
    id: `pourAt${i}`,
    label: '時間',
    clock: true,
    step: 5,
    min: 0,
    max: 3600,
    start: 0,
    onCommit: (n, raw) => {
      if (n === state.pours[i].atSec) return;
      const ok = n != null && !Number.isNaN(n);
      const from = state.pours.map((x, j) => (j === i ? { ...x, atSec: row.lastAt } : x)); // 読めない時間を直したときも、その前の時間からの差でずらす
      const r = movePour(from, i, ok ? n : raw, { follow: $('follow').checked });
      state.pours = r.pours;
      if (ok) row.lastAt = n;
      moveTarget(r.deltaSec);
      afterPourEdit();
    },
  });
  row.toG = stepperField({
    id: `pourTo${i}`,
    label: '累計',
    unit: 'g',
    step: 5,
    decimals: 1,
    min: 1,
    max: 3000,
    onCommit: (n, raw) => {
      if (n === state.pours[i].toG) return;
      state.pours[i].toG = n == null || Number.isNaN(n) ? raw : n;
      afterPourEdit();
    },
  });
  row.sec = stepperField({
    id: `pourSec${i}`,
    label: '注ぐ秒数',
    unit: '秒',
    step: 1,
    min: 1,
    max: 600,
    onCommit: (n, raw) => {
      state.pours[i].pourSec = n == null || Number.isNaN(n) ? raw : n;
      state.pours[i].pourSecManual = n != null; // 空にしたら自動に戻す
      refreshPours();
      showPourError();
    },
  });
  const style = el(
    'select',
    {
      id: `pourStyle${i}`,
      onchange: (e) => {
        state.pours[i].style = e.target.value;
      },
    },
    el('option', { value: '' }, '決めない'),
    ...Object.entries(POUR_STYLES).map(([v, label]) => el('option', { value: v, selected: p.style === v }, label)),
  );
  row.details = el(
    'details',
    { class: 'pour-row' },
    el('summary', {}, el('span', { class: 'pour-no' }, i === 0 ? '蒸らし' : nth), row.at, row.to, row.add),
    el(
      'div',
      { class: 'line-fields', role: 'group', 'aria-label': nth },
      row.time.node,
      // 最後の投は湯量まで注ぐと決まっているので、湯量の欄で変える（合わない数字を入れて保存できない、をなくす）
      isLast ? el('p', { class: 'hint' }, '最後の投は、上の「湯量」まで注ぎます。') : row.toG.node,
      row.sec.node,
      row.flow,
      el('div', {}, el('label', { class: 'label', for: `pourStyle${i}` }, '注ぎ方'), style),
    ),
    state.pours.length > 1 &&
      el(
        'button',
        {
          type: 'button',
          class: 'btn secondary small-btn',
          onclick: () => {
            const r = removePour(state.pours, i);
            state.pours = r.pours;
            moveTarget(r.deltaSec);
            detachTemplate();
            renderPours(null);
            syncNumbers();
            showPourError();
          },
        },
        `${nth}を消す`,
      ),
  );
  // 開くのは1つだけ（ほかの投は閉じて、全体が見えるようにする）
  row.details.querySelector('summary').addEventListener('click', () => {
    if (!row.details.open) for (const other of rows) if (other !== row) other.details.open = false;
  });
  return row;
}

/** 投の行を作り直す。open は開いておく投の番号（省くと、今開いている投のまま） */
function renderPours(open = rows.findIndex((r) => r.details.open)) {
  rows = state.pours.map(pourRow);
  if (open != null && rows[open]) rows[open].details.open = true;
  $('pours').replaceChildren(...rows.map((r) => r.details));
  refreshPours();
}

/** 投の行の数字を今の値にそろえる（部品は作り直さない） */
function refreshPours() {
  recalcAutoSecs();
  let prev = 0;
  state.pours.forEach((p, i) => {
    const row = rows[i];
    if (!row) return;
    const g = toNum(p.toG);
    const add = g > 0 && prev != null ? Math.round((g - prev) * 10) / 10 : null;
    row.at.textContent = typeof p.atSec === 'number' ? formatSec(p.atSec) : '？';
    row.to.textContent = g > 0 ? `${g}gまで` : '？g';
    row.add.textContent = add != null ? `${add > 0 ? '+' : ''}${add}g` : '';
    row.time.set(p.atSec);
    if (typeof p.atSec === 'number') row.lastAt = p.atSec;
    row.toG.set(p.toG);
    prev = g > 0 ? g : null;
  });
  const last = toNum(state.pours.at(-1)?.toG);
  $('fitPours').hidden = !(last > 0 && valid(state.waterG, 10, 3000) && Math.abs(last - state.waterG) > 0.5);
}

function afterPourEdit() {
  detachTemplate();
  refreshPours();
  syncNumbers();
  showPourError();
}

/** 注湯の誤り（前の投より早い・累計が減っている・注ぎ終わらない）を、保存を待たずにその場で出す */
function showPourError() {
  form.querySelector('.field-error[data-for="pours"]').textContent = normalizeRecipeInput(state).errors.pours ?? '';
}

/** 各投の流速を表示し直す */
function updateFlows() {
  let prev = 0;
  state.pours.forEach((p, i) => {
    const g = toNum(p.toG);
    const f = g > 0 && prev != null ? flowOf(g - prev, toNum(p.pourSec)) : null;
    if (rows[i]) rows[i].flow.textContent = f != null ? `流速 ${f}g/秒${p.pourSecManual ? '' : '（自動）'}` : '';
    prev = g > 0 ? g : null;
  });
}

$('addPour').addEventListener('click', () => {
  const r = addPourAtEnd(state.pours);
  state.pours = r.pours;
  moveTarget(r.deltaSec);
  detachTemplate();
  renderPours(state.pours.length - 1);
  syncNumbers();
  showPourError();
});

$('fitPours').addEventListener('click', () => {
  state.pours = refillSecs(
    scalePoursToWater(
      state.pours.map((p) => ({ ...p, toG: toNum(p.toG) })),
      state.waterG,
    ),
  );
  renderPours();
  showPourError();
});

// ---- 器具の選択 ----
function fillSelect(select, items, selectedId) {
  select.replaceChildren(
    el('option', { value: '' }, items.length ? '（選ばない）' : '（未登録）'),
    ...items.map((e) => el('option', { value: e.id, selected: e.id === selectedId }, e.name)),
  );
  // 削除された器具が選ばれていたら「選ばない」にする
  if (selectedId && !items.some((e) => e.id === selectedId)) select.value = '';
}

/** 畳んだままでも、選んだ器具とメモが分かるようにする */
function syncNotes() {
  const names = ['dripperId', 'grinderId', 'filterId', 'kettleId'].filter((k) => $(k).value).map((k) => $(k).selectedOptions[0].textContent);
  $('gearNow').textContent = names.length ? `${names[0]}${names.length > 1 ? ` ほか${names.length - 1}` : ''}` : '選んでいません';
  $('memoNow').textContent = String(state.memo ?? '').trim() ? 'あり' : '';
}

function syncGrindStep() {
  const g = grinders.find((x) => x.id === $('grinderId').value);
  grind.setStep(g?.attrs?.step > 0 ? g.attrs.step : 1);
}

for (const k of ['grinderId', 'dripperId', 'filterId', 'kettleId']) {
  $(k).addEventListener('change', (e) => {
    state[k] = e.target.value;
    if (k === 'grinderId') syncGrindStep();
    syncNotes();
  });
}
$('bloomStir').addEventListener('change', (e) => {
  state.bloomStir = e.target.checked;
  syncNumbers();
});
$('favorite').addEventListener('change', (e) => (state.favorite = e.target.checked));
$('memo').addEventListener('input', (e) => {
  state.memo = e.target.value;
  syncNotes();
});

// ---- 保存 ----
function showErrors(errors) {
  for (const box of form.querySelectorAll('.field-error')) box.textContent = errors[box.dataset.for] ?? '';
  const first = Object.keys(errors)[0];
  if (!first) return;
  const node = first === 'pours' ? $('pours') : $(first);
  // 誤りが畳んだ中にあれば開く
  node?.closest('details')?.setAttribute('open', '');
  node?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  document.activeElement?.blur?.(); // 打ったばかりの欄を確定させる（iPhone はボタンを押しても欄からカーソルが外れない）
  const input = { ...state, name: $('name').value, grindSetting: grind.input.value, tempC: temp.input.value, doseG: dose.input.value, waterG: water.input.value };
  const { value, errors } = normalizeRecipeInput(input);
  showErrors(errors);
  if (Object.keys(errors).length) {
    showMessage('入力を直してください', 'error');
    return;
  }
  $('save').disabled = true;
  try {
    if (editId) await updateRecipe(db, editId, value);
    else await addRecipe(db, value);
    location.replace('recipes.html');
  } catch (err) {
    console.error(err);
    showMessage('保存できませんでした。もう一度押してください', 'error');
    $('save').disabled = false;
  }
});

$('delete').addEventListener('click', async () => {
  if (!(await askConfirm('このレシピを削除しますか？元に戻せません（これまでの抽出の記録は消えません）', { ok: '削除する', danger: true }))) return;
  await deleteRecipe(db, editId);
  location.replace('recipes.html');
});

async function init() {
  const equipment = await listEquipment(db);
  const groups = groupEquipmentByKind(equipment);
  grinders = groups.grinder;
  recipes = await listRecipes(db);
  if (editId || copyId) {
    const recipe = await getRecipe(db, editId ?? copyId);
    if (!recipe) {
      $('title').textContent = 'レシピが見つかりません';
      form.hidden = true;
      form.after(el('p', { class: 'muted' }, '削除したのかもしれません。'), el('p', {}, el('a', { class: 'btn block', href: 'recipes.html' }, 'レシピ帳へ')));
      return;
    }
    const title = editId ? 'レシピの編集' : 'レシピを写して作る';
    document.title = `${title} - Pourfolio`;
    $('title').textContent = title;
    $('sub').textContent = editId ? recipe.name : `「${recipe.name}」を写しました。変えたい所だけ直して保存してください（元のレシピは変わりません）`;
    $('sub').hidden = false;
    $('deleteRow').hidden = !editId;
    state = editId ? recipeToState(recipe) : copyRecipeState(recipe, recipes);
    ratio = recipe.template?.ratio ?? ratioOf(recipe.doseG, recipe.waterG) ?? DEFAULT_RATIO;
    $('name').value = state.name;
  } else {
    const settings = await getSettings(db);
    state = newRecipeState({ doseG: doseFromSettings(settings), ...defaultEquipmentIds(equipment) });
    ratio = state.template.ratio;
  }
  fillSelect($('grinderId'), groups.grinder, state.grinderId);
  fillSelect($('dripperId'), groups.dripper, state.dripperId);
  fillSelect($('filterId'), groups.filter, state.filterId);
  fillSelect($('kettleId'), groups.kettle, state.kettleId);
  for (const k of ['grinderId', 'dripperId', 'filterId', 'kettleId']) state[k] = $(k).value;
  syncGrindStep();
  grind.set(state.grindSetting);
  $('bloomStir').checked = state.bloomStir;
  $('favorite').checked = state.favorite;
  $('memo').value = state.memo;
  syncTemplate();
  renderPours(null);
  syncNumbers();
  syncNotes();
}

registerServiceWorker();
init().catch((err) => {
  console.error(err);
  showMessage('読み込めませんでした。開き直してください', 'error');
});

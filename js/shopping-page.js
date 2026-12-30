// 買い物リスト（C5）：注文の目安日、次に買う候補、注文メモ、お届けの日数
import { openDb, readAll, getSettings, updateSettings } from './db.js';
import { restockPlan, restockText, bulkBuyPlan, bulkBuyText, normalizeShippingInput } from './core/restock.js';
import { nextBeanCandidates, orderGrams, nextBeanMemo } from './core/next-bean.js';
import { doseFromSettings } from './core/inventory.js';
import { freezerCount } from './core/frozen.js';
import { yen } from './core/cost.js';
import { deliveryDays, DEFAULT_DELIVERY_DAYS } from './core/orders.js';
import { localYmd, formatG, formatYmdJa } from './core/format.js';
import { $, el, showMessage } from './ui.js';
import { registerServiceWorker } from './pwa.js';

const db = openDb();
let plan = null;
let candidates = [];
const picked = new Set();
let data = null;
let settings = {};

function renderPlan() {
  const t = restockText(plan);
  $('planTitle').textContent = t.title;
  $('planText').textContent = t.text;
  $('planCard').classList.toggle('alert-card', plan.status === 'now' || plan.status === 'soon');
  const rows = [
    ['手元の豆', formatG(plan.onHandG)],
    plan.orderedCount > 0 && ['入荷待ち', `${plan.orderedCount}袋（約${formatG(plan.incomingG)}）`],
    plan.runoutYmd && ['なくなる日', `${formatYmdJa(plan.runoutYmd)}ごろ`],
    ['お届け', `${plan.deliveryDays}日${plan.deliveryLearned ? '（これまでの実績）' : ''}`],
    ['休ませる', `${plan.restDays}日${plan.roastLevel ? `（${plan.roastLevel}）` : ''}`],
  ].filter(Boolean);
  $('deliveryNow').textContent = `${plan.deliveryDays}日`;
  $('planNumbers').replaceChildren(...rows.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]));
}

const BADGES = { explore: '開拓', steady: '定番' };

function candidateRow(c) {
  const facts = [
    `予想★${c.predicted}`,
    c.source === 'wish' ? '気になる豆' : `${c.bags}袋買った`,
    c.priceJpy != null ? `${c.priceJpy.toLocaleString('ja-JP')}円${c.labelWeightG ? `/${c.labelWeightG}g` : ''}` : '',
    c.inStock ? '在庫あり' : '',
  ].filter(Boolean);
  const roast = c.roastLevel ? `焙煎度は${c.roastLevel}${c.roastWhy ? `（${c.roastWhy}）` : ''}` : '';
  return el(
    'div',
    { class: 'shop-row' },
    el(
      'label',
      { class: 'check-row' },
      el('input', {
        type: 'checkbox',
        checked: picked.has(c.key),
        onchange: (e) => {
          if (e.target.checked) picked.add(c.key);
          else picked.delete(c.key);
          renderMemo();
        },
      }),
      el(
        'span',
        { class: 'shop-main' },
        el('span', { class: 'shop-name' }, c.name, c.badge && el('span', { class: `pill ${c.badge}` }, BADGES[c.badge])),
        el('span', { class: 'muted' }, facts.join('・')),
        ...c.reasons.map((r) => el('span', { class: 'next-reason' }, r)),
        roast && el('span', { class: 'pref-note' }, roast),
      ),
    ),
    c.productUrl && el('a', { class: 'link-more', href: c.productUrl, target: '_blank', rel: 'noopener noreferrer' }, '店のページ'),
  );
}

/** はじめに出す候補の数（残りは「ほか○つも見る」で） */
const FIRST_CANDIDATES = 5;
let showAll = false;

function renderCandidates() {
  // 印を付けた豆は、畳んでいても必ず出す
  const shown = showAll ? candidates : candidates.filter((c, i) => i < FIRST_CANDIDATES || picked.has(c.key));
  const rest = candidates.length - shown.length;
  $('moreCandidates').hidden = rest === 0;
  $('moreCandidates').textContent = `ほか${rest}つも見る`;
  $('candidates').replaceChildren(
    ...(candidates.length ? shown.map(candidateRow) : [el('p', { class: 'muted' }, '豆を登録するか、気になる豆を足すと、ここに候補が出ます。')]),
  );
}

$('moreCandidates').addEventListener('click', () => {
  showAll = true;
  renderCandidates();
});

function renderMemo() {
  const chosen = candidates.filter((c) => picked.has(c.key));
  const slots = Number.isInteger(settings.freezerSlots) ? Math.max(0, settings.freezerSlots - freezerCount(data?.portions ?? [])) : null;
  const amounts = orderGrams({ picked: chosen, plan, beans: data?.beans ?? [], freeSlots: slots, doseG: doseFromSettings(settings) });
  $('memo').value = chosen.length ? nextBeanMemo(chosen, plan, amounts) : '';
  $('memoCard').hidden = chosen.length === 0;
  $('bulkCard').hidden = chosen.length === 0;
  renderBulk();
}

/** 送料無料ラインのまとめ買い案 */
function renderBulk() {
  if (!data) return;
  const chosen = candidates.filter((c) => picked.has(c.key));
  const b = bulkBuyPlan({ picked: chosen, candidates, settings, portions: data.portions, beans: data.beans, doseG: doseFromSettings(settings) });
  $('bulkText').textContent = bulkBuyText(b);
  const list = b.status === 'short' ? b.suggestions : [];
  $('bulkList').replaceChildren(
    ...list.map((s) => {
      const facts = [`＋${yen(s.addJpy)}`];
      if (s.addG != null) facts.push(`約${formatG(s.addG)}`);
      if (s.fits === true) facts.push(`冷凍庫に入ります（${s.portionsNeeded}袋分）`);
      if (s.fits === false) facts.push(`冷凍庫の空き（${b.freeSlots}袋）に入りきりません（${s.portionsNeeded}袋分）`);
      return el(
        'div',
        { class: 'shop-row' },
        el('span', { class: 'shop-main' }, el('span', { class: 'shop-name' }, s.names.join('＋')), el('span', { class: 'muted' }, facts.join('・'))),
        el(
          'button',
          {
            class: 'btn secondary small',
            type: 'button',
            onclick: () => {
              for (const k of s.keys) picked.add(k);
              renderCandidates();
              renderMemo();
              showMessage(`${s.names.join('・')}を注文メモに足しました`);
            },
          },
          '足す',
        ),
      );
    }),
  );
  const notes = [];
  if (b.status === 'short' && !list.length) notes.push('ほかの候補を足してもラインに届きません（価格が未入力の候補は使えません）');
  if (b.status === 'short' && b.freeSlots == null) notes.push('「冷凍庫に入る袋の数」を入れると、足した豆が冷凍庫に入るかも確かめます');
  if (b.status === 'short' && list.length) notes.push('足した分は、飲み頃を過ぎる前に1杯分ずつ冷凍しておくと長く楽しめます');
  $('bulkNote').textContent = notes.join('。');
}

function renderShipSettings() {
  for (const k of ['shippingJpy', 'freeShippingJpy', 'freezerSlots']) {
    if (document.activeElement !== $(k)) $(k).value = settings[k] != null ? String(settings[k]) : '';
  }
  $('freezerHint').textContent = `いま冷凍中の袋：${freezerCount(data?.portions ?? [])}袋`;
}

function renderDelivery(all, settings) {
  const d = deliveryDays(all.beans, settings.deliveryDays);
  $('deliveryNote').textContent = d.learned
    ? `これまでの${d.samples}回の注文では、中央値${d.days}日で届いています（この値を使います）。実績が2回より少ないときは、下の日数を使います。`
    : `注文日と到着日のある注文が2回以上になると、実績から計算します。それまでは下の日数を使います。`;
  if (document.activeElement !== $('deliveryDays')) $('deliveryDays').value = String(settings.deliveryDays ?? DEFAULT_DELIVERY_DAYS);
}

async function render() {
  const [all, loaded] = await Promise.all([readAll(db), getSettings(db)]);
  settings = loaded;
  const alive = (r) => r.deletedAt == null;
  data = {
    beans: all.beans.filter(alive),
    txs: all.inventoryTx.filter(alive),
    portions: all.frozenPortions.filter(alive),
    brews: all.brews,
    tastings: all.tastings,
  };
  plan = restockPlan({ ...data, settings, today: localYmd() });
  candidates = nextBeanCandidates({ beans: data.beans, brews: all.brews, tastings: all.tastings, experiments: all.experiments, wishlist: all.wishlist });
  // 消えた候補の印は外す（気になる豆を消したときなど）
  for (const k of [...picked]) if (!candidates.some((c) => c.key === k)) picked.delete(k);
  renderPlan();
  renderCandidates();
  renderMemo();
  renderDelivery(all, settings);
  renderShipSettings();
}

$('copyMemo').addEventListener('click', async () => {
  const text = $('memo').value;
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    showMessage('注文メモをコピーしました');
  } catch {
    $('memo').focus();
    $('memo').select();
    showMessage('コピーできませんでした。メモを長押しして「コピー」を選んでください', 'error');
  }
});

$('deliveryForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const n = Number(String($('deliveryDays').value).normalize('NFKC').trim());
  if (!Number.isInteger(n) || n < 0 || n > 30) return showMessage('0〜30の日数で入れてください', 'error', 'deliveryMsg');
  await updateSettings(db, { deliveryDays: n });
  showMessage('保存しました', 'ok', 'deliveryMsg');
  await render();
});

$('shipForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const raw = { shippingJpy: $('shippingJpy').value, freeShippingJpy: $('freeShippingJpy').value, freezerSlots: $('freezerSlots').value };
  const { value, errors } = normalizeShippingInput(raw);
  for (const span of event.target.querySelectorAll('.field-error')) span.textContent = errors[span.dataset.for] ?? '';
  if (Object.keys(errors).length) return;
  await updateSettings(db, value);
  showMessage('保存しました', 'ok', 'shipMsg');
  await render();
});

registerServiceWorker();
render().catch((err) => {
  console.error(err);
  $('planTitle').textContent = '読み込めませんでした。開き直してください';
});

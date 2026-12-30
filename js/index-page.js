// ホーム（E1）：途中の抽出・まだ評価していない1杯、今日の1杯、お知らせ（1件1行、js/notices.js）、豆の飲み頃、カフェイン、直近の抽出
import { isStandalone, registerServiceWorker, requestPersistentStorage } from './pwa.js';
import { installAdvice } from './core/install.js';
import { loadDraft } from './brew-draft.js';
import { openDb, readAll, getSettings, setDeviceSettings, getUnratedBrew, getCoolPromptBrew, markMaintenanceDone, snoozeMaintenance, listEquipment, listBrews } from './db.js';
import { dueMaintenance, SNOOZE_DAYS } from './core/maintenance.js';
import { EQUIPMENT_KINDS } from './core/equipment.js';
import { singleFlight } from './core/once.js';
import { APP_VERSION, versionLabel, whatsNew } from './core/version.js';
import { restockPlan, restockText } from './core/restock.js';
import { brewLine, tastingSummary } from './core/tastings.js';
import { backupReminder, beanRows, alertText, alertTitle, recentBrews, icedHref, hotText, todayActions, HOME_BEANS } from './core/home.js';
import { pickPendingSuggestion } from './core/dialin.js';
import { doseFromSettings } from './core/inventory.js';
import { localYmd, formatG, formatDateTimeJa } from './core/format.js';
import { agoText } from './core/brews.js';
import { STAGES } from './core/freshness.js';
import { openExperiments, experimentStatus, STATUS_LABELS, KIND_LABELS, kindOf } from './core/compare.js';
import { todayPicks, pickHref } from './core/today.js';
import { MOODS, moodForHour } from './core/plan-adjust.js';
import { analysisRows } from './core/analysis.js';
import { todayCaffeine, caffeineKeeper } from './core/caffeine.js';
import { usualCup } from './core/usual.js';
import { autosaveSupported, getAutosaveState, resumeAutosave } from './autosave-file.js';
import { $, el, freshnessPill, frozenPill } from './ui.js';
import { showCard } from './dismiss-card.js';
import { watchNotices } from './notices.js';
import { syncWeather } from './weather-sync.js';
import { placeOf, hotLineOf, hotDay } from './core/weather.js';
import { seasonReview } from './core/life.js';
import { wrappedNotice } from './core/wrapped.js';

registerServiceWorker();
requestPersistentStorage();
watchNotices($('notices'));

const db = openDb();
const alive = (r) => r && r.deletedAt == null;

const advice = installAdvice({
  userAgent: navigator.userAgent,
  maxTouchPoints: navigator.maxTouchPoints,
  standalone: isStandalone(),
});
if (advice === 'ios-browser') showCard($('installCard'), 'install');

const draft = loadDraft();
if (draft) {
  showCard($('resumeCard'), 'resume', `${draft.startedAtMs ?? ''}${draft.returnSearch ?? ''}`);
  // いつ始めたかを出す（放っておいた下書きだと分かるように、総仕上げの60番）
  if (draft.startedAtMs != null) $('resumeWhen').textContent = `${formatDateTimeJa(new Date(draft.startedAtMs))}に始めました（${agoText(draft.startedAtMs, Date.now())}）`;
  $('resumeLink').href = `brew.html${draft.returnSearch ?? ''}`;
}

const enc = encodeURIComponent;

function renderBackup(settings, all) {
  const hasRecords = all.beans.some(alive) || all.brews.some(alive);
  const r = backupReminder({ lastBackupAt: settings.lastBackupAt, brews: all.brews, hasRecords });
  if (r.due) showCard($('backupCard'), 'backup');
  $('backupReason').textContent = r.reason;
}

async function renderUnrated(beanName) {
  const brew = await getUnratedBrew(db);
  if (!brew) return;
  $('unratedText').textContent = [beanName(brew.beanId) || '豆なし', brewLine(brew)].join('　');
  $('unratedLink').href = `tasting.html?brew=${enc(brew.id)}`;
  showCard($('unratedCard'), 'unrated', brew.id);
}

/** 飲み比べ・トライアングル（X27・F7・B6）の途中（いちばん新しい1つ） */
function renderCompare(all) {
  const e = openExperiments(all.experiments)[0];
  if (!e) return;
  $('compareHead').textContent = `${KIND_LABELS[kindOf(e)]}の途中です`;
  $('compareText').textContent = `${e.title}（${STATUS_LABELS[experimentStatus(e)]}）`;
  $('compareLink').href = `compare.html?id=${enc(e.id)}`;
  showCard($('compareCard'), 'compare', e.id);
}

/** 冷めた味の評価（B5）：落ち切って15分〜1時間で、冷めてからの評価がまだの1杯。閉じた杯には出さない（2-8） */
async function renderCool(beanName) {
  const brew = await getCoolPromptBrew(db);
  if (!brew) return;
  $('coolText').textContent = [beanName(brew.beanId) || '豆なし', brewLine(brew)].join('　');
  $('coolLink').href = `tasting.html?brew=${enc(brew.id)}&stage=cool`;
  showCard($('coolCard'), 'cool', brew.id);
}

/**
 * 今日の1杯：主役のボタンは1つ（まだ使っていない提案 D-059 → おすすめの1位 D-130 → 前回と同じ）。
 * 残りと「いつもの1杯」（X15）は、その下に小さく並べる（並べ方は js/core/home.js の todayActions、D-190）
 */
function renderToday(all, beanName, settings) {
  const now = new Date();
  const brews = all.brews.filter(alive).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const last = brews[0];
  const hasBeans = all.beans.some(alive);
  const hasRecipes = all.recipes.some(alive);

  const mood = moodForHour(now.getHours());
  const rows = beanRows({ beans: all.beans, txs: all.inventoryTx, portions: all.frozenPortions, doseG: doseFromSettings(settings), today: localYmd(now) });
  const caf = todayCaffeine(analysisRows(all), now).mg;
  const pick = todayPicks({ rows, brews: all.brews, tastings: all.tastings, beans: all.beans, now, mood, cutoff: settings.caffeineCutoff ?? null, todayCaffeineMg: caf, n: 1 })[0];
  const pending = last ? pickPendingSuggestion(all.suggestions, last.beanId, all.brews) : null;
  const usual = usualCup({ brews: all.brews, tastings: all.tastings, recipes: all.recipes, usableBeanIds: rows.filter((r) => r.cups >= 1).map((r) => r.bean.id), now });
  todayPickHref = pick ? pickHref(pick) : null;

  const { main, quick } = todayActions({
    pending: pending && { href: `brew.html?suggestion=${enc(pending.id)}`, what: beanName(last.beanId) },
    pick: pick && { href: todayPickHref, what: pick.bean.name },
    usual: usual && { href: usual.href, what: usual.beanId ? beanName(usual.beanId) : usual.recipe.name },
    last: last && { href: 'brew.html?from=last', what: beanName(last.beanId) || '豆なし' },
    hasBeans,
    hasRecipes,
  });

  // 主役が何か（豆の名前と理由）。提案のときは提案の中身、前回と同じのときは前回の数字
  const name = { suggestion: main.what, pick: main.what, last: main.what }[main.kind] ?? '';
  $('pickName').textContent = name;
  $('pickName').hidden = !name;
  if (main.kind === 'suggestion') {
    $('todayText').textContent = '前回の評価から、次の1杯の直し方を出しています';
    $('todaySuggest').textContent = `提案：${pending.action.short ?? pending.action.text}`;
    $('todaySuggest').hidden = false;
  } else if (main.kind === 'pick') {
    $('todayText').textContent = [...pick.reasons.slice(0, 2), hasRecipes ? '' : '最初のレシピは、似た豆や焙煎度から決めます'].filter(Boolean).join('・');
  } else if (main.kind === 'last') {
    const p = last.planned ?? {};
    const recipe = all.recipes.find((r) => r.id === last.recipeId && alive(r));
    $('todayText').textContent = [recipe?.name ?? p.name, p.doseG != null && p.waterG != null ? `${p.doseG}g・${p.waterG}g` : ''].filter(Boolean).join('　');
  } else {
    $('todayText').textContent = hasBeans ? 'レシピを選んで、最初の1杯を淹れましょう。' : 'まず、届いた豆を登録しましょう。';
  }
  $('todayMain').replaceChildren(el('a', { class: 'btn block', href: main.href }, main.label));
  $('todayQuick').hidden = quick.length === 0;
  $('todayQuick').replaceChildren(
    ...quick.map((q) => el('a', { class: 'quick-btn', href: q.href }, el('span', { class: 'quick-label' }, q.label), q.what && el('span', { class: 'quick-what' }, q.what))),
  );
  $('todayMore').hidden = !pick;
}

/** 今日の1杯の1位で淹れる URL（暑い日のカードでアイスにして使う） */
let todayPickHref = null;

/**
 * 天気（X16）：必要なら問い合わせて、まだ天気のない杯に入れる。暑い日はアイスをすすめる。
 * 通信できない・地点を決めていないときは何もしない（ほかのカードは先に出しておく）
 */
async function renderWeather(all, settings) {
  const place = placeOf(settings);
  if (!place) return;
  const { cache } = await syncWeather(db, { settings, brews: all.brews });
  const d = hotDay({ cache, now: new Date(), line: hotLineOf(settings) });
  if (!d.hot) return;
  $('hotTitle').textContent = `今日は暑い日です（最高${d.maxC}℃）`;
  $('hotText').textContent = hotText({ maxC: d.maxC, line: d.line, placeName: place.name });
  $('hotLink').href = icedHref({ pickHref: todayPickHref, hasLast: all.brews.some(alive) });
  showCard($('hotCard'), 'hot', d.ymd);
}

/** 季節の変わり目（X20）：去年の同じ季節の好み */
function renderSeason(all) {
  const r = seasonReview({ rows: analysisRows(all), now: new Date() });
  if (!r) return;
  $('seasonTitle').textContent = `${r.label}になりました`;
  $('seasonText').textContent = `${r.text}今年の${r.label}のレシピを見直してみませんか。`;
  showCard($('seasonCard'), 'season', r.key);
}

/** 年間まとめ（X5）：12月はその年、1月は前の年 */
function renderWrapped(all) {
  const n = wrappedNotice({ brews: all.brews, now: new Date() });
  if (!n) return;
  $('wrappedTitle').textContent = `${n.year}年のまとめができました`;
  $('wrappedLink').href = `wrapped.html?year=${n.year}`;
  showCard($('wrappedCard'), 'wrapped', n.key);
}

/** カフェイン・タイムキーパー（X17）。淹れた記録があるか、控える時刻を決めたときに出す */
function renderCaffeine(all, settings) {
  const now = new Date();
  const cutoff = settings.caffeineCutoff ?? null;
  if (!all.brews.some(alive) && !cutoff) return;
  const { mg, unknown } = todayCaffeine(analysisRows(all), now);
  const k = caffeineKeeper({ now, cutoff, mg });
  $('cafMain').textContent = k.main;
  $('cafFill').style.width = `${k.pct}%`;
  $('cafFill').classList.toggle('over', k.late);
  $('cafMeter').setAttribute('aria-label', `目安の${k.pct}%`);
  $('cafSub').textContent = `${k.sub}${unknown ? `（量のわからない${unknown}杯を除く）` : ''}`;
  $('cafCard').hidden = false;
}

/** 飲み頃の帯（4段階の色＋今日の印） */
function bandNode(row) {
  if (!row.band) return el('p', { class: 'muted small' }, '焙煎日がないので飲み頃は出せません');
  const f = row.freshness;
  return el(
    'div',
    { class: 'band', role: 'img', 'aria-label': `${f.label}。焙煎から${f.days}日` },
    ...row.band.segments.map((s) => el('span', { class: `band-seg stage-${s.stage}`, style: `width:${(s.share * 100).toFixed(2)}%`, title: STAGES[s.stage] })),
    el('span', { class: 'band-mark', style: `left:${(row.band.pos * 100).toFixed(2)}%` }),
  );
}

function renderBeans(rows, hasBeans = true) {
  const alerts = rows.filter((r) => r.alerts.length);
  // 知らせの種類（残り少ない・なくなった・早めに消費）か豆が変わったら、閉じていてもまた出す（1杯ごとの残量の変化では出し直さない）
  if (alerts.length) showCard($('alertCard'), 'alert', alerts.map((r) => `${r.bean.id}=${r.alerts.join('+')}`).join('|'));
  $('alertTitle').textContent = alertTitle(alerts);
  $('alerts').replaceChildren(
    ...alerts.map((r) =>
      el('li', {}, el('a', { href: `bean.html?id=${enc(r.bean.id)}` }, el('strong', {}, r.bean.name), el('span', { class: 'alert-text' }, alertText(r)))),
    ),
  );

  if (!rows.length) {
    $('beanBands').replaceChildren(
      el('p', { class: 'muted' }, hasBeans ? '飲みかけの豆はありません。届いた豆を登録すると飲み頃を表示します' : 'まだ豆はありません。豆を登録すると飲み頃を表示します'),
      // 1袋もないときは「今日の1杯」の大きいボタンが豆の登録なので、ここには出さない
      ...(hasBeans ? [el('a', { class: 'btn secondary', href: 'bean-edit.html' }, '＋ 豆を登録する')] : []),
    );
    return;
  }
  // 多いときは先頭の3つだけ（並びは豆の一覧と同じ）。残りは「豆と在庫」で見る
  if (rows.length > HOME_BEANS) $('beansMore').textContent = `ほか${rows.length - HOME_BEANS}袋も見る`;
  $('beanBands').replaceChildren(
    ...rows.slice(0, HOME_BEANS).map((r) => {
      const f = r.freshness;
      const days = r.frozenOnly ? '' : f ? (f.days >= 0 ? `焙煎から${f.days}日` : `焙煎まであと${-f.days}日`) : '';
      return el(
        'a',
        { class: 'band-row', href: `bean.html?id=${enc(r.bean.id)}` },
        el('div', { class: 'bean-card-top' }, el('span', { class: 'bean-name' }, r.bean.name), r.frozenOnly ? frozenPill() : freshnessPill(f)),
        !r.frozenOnly && bandNode(r),
        el(
          'div',
          { class: 'band-meta' },
          el('span', { class: 'num' }, `残り ${formatG(Math.max(r.remainingG, 0))}`),
          el('span', {}, `あと${r.cups}杯`),
          r.frozenCount > 0 && el('span', { class: 'muted' }, `冷凍${r.frozenCount}袋を含む`),
          days && el('span', { class: 'muted' }, days),
        ),
      );
    }),
  );
}

function renderRecent(all, beanName) {
  const list = recentBrews(all.brews, all.tastings);
  if (!list.length) {
    $('recent').replaceChildren(el('li', { class: 'muted' }, 'まだ抽出の記録はありません。淹れて保存すると表示します'));
    return;
  }
  $('recent').replaceChildren(
    ...list.map(({ brew, tasting }) =>
      el(
        'li',
        {},
        el(
          'a',
          { href: `tasting.html?brew=${enc(brew.id)}` },
          el('span', {}, [beanName(brew.beanId) || '豆なし', brewLine(brew)].join('　')),
          el(
            'span',
            { class: 'muted' },
            tasting ? tastingSummary(tasting) || 'メモだけ' : '未評価',
          ),
        ),
      ),
    ),
  );
}

/** 更新のあとに一度だけ「Ver ○ になりました」を出す。出したら（出さないときも）今の番号を覚える */
async function renderWhatsNew(settings, all) {
  const hasRecords = all.beans.some(alive) || all.brews.some(alive);
  const news = whatsNew({ lastSeen: settings.lastSeenVersion, hasRecords });
  if (news.show) {
    $('whatsNewTitle').textContent = `${versionLabel(news.version)} になりました`;
    $('whatsNewList').replaceChildren(...news.items.map((t) => el('li', {}, t)));
    $('whatsNewCard').hidden = false;
  }
  if (settings.lastSeenVersion !== APP_VERSION) await setDeviceSettings(db, { lastSeenVersion: APP_VERSION });
}

$('whatsNewClose').addEventListener('click', () => {
  $('whatsNewCard').hidden = true;
});

/** 買い足しの目安：注文の目安日が近い（3日以内・過ぎた）ときだけ出す */
function renderRestock(all, settings) {
  const plan = restockPlan({
    beans: all.beans,
    txs: all.inventoryTx,
    portions: all.frozenPortions,
    brews: all.brews,
    tastings: all.tastings,
    settings,
    today: localYmd(),
  });
  if (plan.status !== 'now' && plan.status !== 'soon') return;
  const t = restockText(plan);
  $('restockTitle').textContent = t.title;
  $('restockText').textContent = t.text;
  showCard($('restockCard'), 'restock', `${t.title}|${t.text}`);
}

/**
 * 器具のお手入れ（D4）：時期が来たものを並べ、「済んだ」「3日後に」を出す。
 * グラインダーを済みにしたら、ゼロ点を確かめる案内に置き換える（分解・清掃で目盛りがずれることがあるため、spec 4章）
 */
function renderMaintenance(equipment, brews) {
  const due = dueMaintenance(equipment, brews, new Date());
  $('mtCard').hidden = due.length === 0;
  $('mtList').replaceChildren(...due.map(mtItem));
}

function mtItem(s) {
  const eq = s.eq;
  const li = el('li', { class: 'mt-item' });
  const act = (fn) =>
    singleFlight(async () => {
      try {
        await fn();
      } catch (err) {
        console.error(err);
        li.append(el('p', { class: 'error' }, 'できませんでした。もう一度押してください'));
        return;
      }
      await refreshMaintenance(li, eq, s.label);
    });
  li.append(
    el('p', {}, el('strong', {}, `${EQUIPMENT_KINDS[eq.kind]}「${eq.name}」の${s.label}`), el('span', { class: 'muted' }, `（${s.why}）`)),
    el('p', { class: 'muted small' }, s.how),
    el(
      'div',
      { class: 'row' },
      el('button', { type: 'button', class: 'btn secondary', onclick: act(() => markMaintenanceDone(db, eq.id)) }, '済んだ'),
      el('button', { type: 'button', class: 'btn secondary', onclick: act(() => snoozeMaintenance(db, eq.id)) }, `${SNOOZE_DAYS}日後に`),
    ),
  );
  return li;
}

/** 押したあと：グラインダーを済みにしたならゼロ点の案内、それ以外は行を消す */
async function refreshMaintenance(li, eq, label) {
  const [equipment, brews] = await Promise.all([listEquipment(db), listBrews(db)]);
  const now = equipment.find((e) => e.id === eq.id);
  const done = now?.maintenance?.lastDoneAt && Date.now() - Date.parse(now.maintenance.lastDoneAt) < 60000;
  if (done && eq.kind === 'grinder') {
    const zero = String(eq.attrs?.zeroPoint ?? '').trim();
    li.replaceChildren(
      el('p', {}, `「${eq.name}」の${label}を済みにしました。`),
      el('p', { class: 'muted' }, zero ? `刃を外したなら、ゼロ点（${zero}）がずれていないか確かめましょう。` : '刃を外したなら、ゼロ点（刃が触れる目盛り）を確かめて、器具に記録しておきましょう。'),
      el('p', {}, el('a', { class: 'btn secondary', href: `equipment-edit.html?id=${encodeURIComponent(eq.id)}` }, 'ゼロ点を見る')),
    );
    return;
  }
  li.remove();
  const rest = dueMaintenance(equipment, brews, new Date());
  if (!rest.length && !$('mtList').querySelector('li')) $('mtCard').hidden = true;
}

/** 自動ファイル保存（X1）が止まっていれば、再開のボタン（許可を聞くのでボタンで） */
async function renderAutosave() {
  if (!autosaveSupported()) return;
  const st = await getAutosaveState();
  if (st.on && st.needsPermission) showCard($('autosaveCard'), 'autosave');
  $('autosaveText').textContent = 'ブラウザを開き直すと、フォルダに書き込む許可がいったん切れます。';
}

$('autosaveResume').addEventListener('click', async () => {
  try {
    if (await resumeAutosave(db)) $('autosaveCard').hidden = true;
  } catch (err) {
    console.error(err);
    $('autosaveText').textContent = '再開できませんでした。「その他」→「データ」でフォルダを選び直してください。';
  }
});

async function init() {
  const [all, settings] = await Promise.all([readAll(db), getSettings(db)]);
  const beanName = (id) => all.beans.find((b) => b.id === id)?.name ?? '';
  renderBackup(settings, all);
  renderToday(all, beanName, settings);
  renderCaffeine(all, settings);
  renderBeans(beanRows({ beans: all.beans, txs: all.inventoryTx, portions: all.frozenPortions, doseG: doseFromSettings(settings), today: localYmd() }), all.beans.some((b) => b.deletedAt == null));
  renderRecent(all, beanName);
  renderRestock(all, settings);
  renderMaintenance(all.equipment, all.brews);
  renderSeason(all);
  renderWrapped(all);
  await renderUnrated(beanName);
  await renderCool(beanName);
  renderCompare(all);
  await renderWhatsNew(settings, all);
  await renderAutosave().catch((err) => console.error(err));
  await renderWeather(all, settings).catch((err) => console.error(err));
}

init().catch((err) => {
  console.error(err);
  $('todayText').textContent = '記録を読み込めませんでした。開き直してください';
  $('todayText').className = 'error'; // 赤い文で（総仕上げの74番）
});

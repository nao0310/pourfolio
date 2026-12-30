// ホーム（E1）と保存の促し（G2）の計算
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  backupReminder,
  lastBackupText,
  freshnessBand,
  beanRows,
  alertText,
  recordSec,
  recentBrews,
  alertTitle,
  todayActions,
  BACKUP_REMIND_DAYS,
  BACKUP_REMIND_BREWS,
} from '../js/core/home.js';
import { freshness } from '../js/core/freshness.js';

// 日付の境目がどの時間帯でも同じになるよう、日本時間の昼（UTCの3時）を使う
const NOW = new Date('2026-11-18T03:00:00Z');
const daysAgo = (d) => new Date(NOW.getTime() - d * 86400000).toISOString();
const brew = (id, createdAt, extra = {}) => ({ id, at: createdAt, createdAt, deletedAt: null, ...extra });

test('保存の促し：7日たったら促す（6日は促さない）', () => {
  assert.equal(BACKUP_REMIND_DAYS, 7);
  assert.equal(backupReminder({ lastBackupAt: daysAgo(6), now: NOW }).due, false);
  const r = backupReminder({ lastBackupAt: daysAgo(7), now: NOW });
  assert.equal(r.due, true);
  assert.equal(r.daysSince, 7);
  assert.equal(r.reason, '前回の書き出しから7日たちました');
});

test('保存の促し：書き出し後に10杯記録したら促す（9杯は促さない、書き出し前の杯と削除済みは数えない）', () => {
  assert.equal(BACKUP_REMIND_BREWS, 10);
  const last = daysAgo(2);
  const after = Array.from({ length: 9 }, (_, i) => brew(`a${i}`, daysAgo(1)));
  const before = [brew('old', daysAgo(3))];
  const deleted = [{ ...brew('del', daysAgo(1)), deletedAt: daysAgo(1) }];
  const nine = backupReminder({ lastBackupAt: last, brews: [...after, ...before, ...deleted], now: NOW });
  assert.equal(nine.brewsSince, 9);
  assert.equal(nine.due, false);
  const ten = backupReminder({ lastBackupAt: last, brews: [...after, brew('a9', daysAgo(1))], now: NOW });
  assert.equal(ten.due, true);
  assert.equal(ten.reason, '前回の書き出しから10杯記録しました');
});

test('保存の促し：一度も書き出していなければ、記録が1件でもあれば促す', () => {
  assert.equal(backupReminder({ lastBackupAt: null, brews: [], hasRecords: false, now: NOW }).due, false);
  assert.equal(backupReminder({ lastBackupAt: null, brews: [], hasRecords: true, now: NOW }).due, true);
  const r = backupReminder({ lastBackupAt: null, brews: [brew('a', daysAgo(1))], now: NOW });
  assert.equal(r.due, true);
  assert.equal(r.never, true);
  assert.equal(r.reason, 'まだ一度も書き出していません');
});

test('最後の書き出しの1行', () => {
  assert.equal(lastBackupText(null, NOW), '最後の書き出し：まだありません');
  assert.equal(lastBackupText(NOW.toISOString(), NOW), '最後の書き出し：11/18（今日）');
  assert.equal(lastBackupText(daysAgo(8), NOW), '最後の書き出し：11/10（8日前）');
});

test('飲み頃の帯：幅の合計は1、今日の位置は0〜1に収まる', () => {
  const f = freshness('2026-11-12', 'シティ', '2026-11-18');
  const band = freshnessBand(f);
  const sum = band.segments.reduce((s, x) => s + x.share, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9);
  assert.deepEqual(band.segments.map((s) => s.stage), ['resting', 'peak', 'past', 'useSoon']);
  // 今日の位置は「飲み頃」の幅の中
  const [rest, peak] = band.segments;
  assert.ok(band.pos > rest.share && band.pos < rest.share + peak.share);
  // 焙煎日が未来なら左端、ずっと前なら右端
  assert.equal(freshnessBand(freshness('2026-11-25', 'シティ', '2026-11-18')).pos, 0);
  assert.equal(freshnessBand(freshness('2025-01-01', 'シティ', '2026-11-18')).pos, 1);
  // 焙煎日がなければ帯は出さない
  assert.equal(freshnessBand(freshness('', 'シティ', '2026-11-18')), null);
});

const tx = (beanId, deltaG, extra = {}) => ({ id: `${beanId}-${deltaG}`, beanId, deltaG, kind: 'in', at: daysAgo(5), deletedAt: null, ...extra });
const bean = (id, extra = {}) => ({ id, name: id, roastLevel: 'シティ', roastDate: '2026-11-10', status: 'open', createdAt: daysAgo(9), deletedAt: null, ...extra });

test('在庫アラート：残り3杯以下（4杯は出さない）と、早めに消費', () => {
  const rows = beanRows({
    beans: [
      bean('four', { roastDate: '2026-11-12' }),
      bean('three', { roastDate: '2026-11-11' }),
      bean('zero', { roastDate: '2026-11-09' }),
      bean('old', { roastDate: '2026-09-01' }),
      bean('noDate', { roastDate: '' }),
    ],
    txs: [tx('four', 60), tx('three', 45), tx('zero', 15), tx('zero', -15, { kind: 'brew' }), tx('old', 200), tx('noDate', 100)],
    doseG: 15,
    today: '2026-11-18',
  });
  const by = Object.fromEntries(rows.map((r) => [r.bean.id, r]));
  assert.deepEqual(by.four.alerts, []);
  assert.deepEqual(by.three.alerts, ['low']);
  assert.equal(alertText(by.three), '残り3杯');
  assert.deepEqual(by.zero.alerts, ['empty']);
  assert.match(alertText(by.zero), /残りがありません/);
  assert.deepEqual(by.old.alerts, ['useSoon']);
  assert.match(alertText(by.old), /早めに消費（焙煎から\d+日）/);
  assert.equal(by.noDate.band, null);
  assert.equal(by.noDate.freshness, null);
});

test('ホームの豆：飲み切り・入荷待ち・削除済みは出さない。削除した在庫履歴は数えない', () => {
  const rows = beanRows({
    beans: [bean('a'), bean('done', { status: 'finished' }), bean('wait', { status: 'ordered' }), bean('gone', { deletedAt: daysAgo(1) })],
    txs: [tx('a', 100), tx('a', -50, { kind: 'brew', deletedAt: daysAgo(1) })],
    doseG: 15,
    today: '2026-11-18',
  });
  assert.deepEqual(rows.map((r) => r.bean.id), ['a']);
  assert.equal(rows[0].remainingG, 100);
  assert.equal(rows[0].cups, 6);
});

test('記録にかかった時間：落ち切ってから評価を保存するまで（タイマーを使った抽出だけ）', () => {
  const b = { at: '2026-11-18T07:00:00.000Z', timerUsed: true, actual: { totalSec: 210 } };
  const t = { createdAt: '2026-11-18T07:03:54.000Z' }; // 落ち切り 07:03:30 から24秒
  assert.equal(recordSec(b, t), 24);
  assert.equal(recordSec({ ...b, timerUsed: false }, t), null);
  assert.equal(recordSec(b, null), null);
  assert.equal(recordSec(b, { createdAt: '2026-11-18T09:00:00.000Z' }), null); // あとで評価した
  assert.equal(recordSec(b, { createdAt: '2026-11-18T07:03:00.000Z' }), null); // 総時間を長めに直した
});

test('直近の抽出：新しい順に3杯、評価と記録の時間を添える', () => {
  const brews = [1, 2, 3, 4].map((i) => brew(`b${i}`, daysAgo(5 - i)));
  brews.push({ ...brew('del', daysAgo(0)), deletedAt: daysAgo(0) });
  const tastings = [{ id: 't4', brewId: 'b4', by: 'me', stage: 'warm', stars: 4, deletedAt: null, updatedAt: daysAgo(1), createdAt: daysAgo(1) }];
  const list = recentBrews(brews, tastings);
  assert.deepEqual(list.map((x) => x.brew.id), ['b4', 'b3', 'b2']);
  assert.equal(list[0].tasting.stars, 4);
  assert.equal(list[1].tasting, null);
  assert.equal(list[0].recordSec, null);
});

test('冷凍ストック：残量と杯数は常温＋冷凍。常温が0で冷凍だけなら「早めに消費」を出さない', () => {
  const portion = (beanId, labelNo, extra = {}) => ({ id: `${beanId}-p${labelNo}`, beanId, labelNo, grams: 15, takenOutAt: null, deletedAt: null, ...extra });
  const old = { roastDate: '2026-10-01' }; // 早めに消費のころ
  const beans = [bean('room', old), bean('frozenOnly', old), bean('mixed')];
  const txs = [tx('room', 100), tx('frozenOnly', 60), tx('frozenOnly', -60, { kind: 'freeze' }), tx('mixed', 30), tx('mixed', -15, { kind: 'freeze' })];
  const portions = [
    portion('frozenOnly', 1),
    portion('frozenOnly', 2),
    portion('frozenOnly', 3),
    portion('frozenOnly', 4, { takenOutAt: daysAgo(1) }),
    portion('mixed', 5),
  ];
  const rows = beanRows({ beans, txs, portions, doseG: 15, today: '2026-11-18' });
  const by = Object.fromEntries(rows.map((r) => [r.bean.id, r]));
  assert.deepEqual(by.room.alerts, ['useSoon']);
  assert.equal(by.frozenOnly.frozenOnly, true);
  assert.equal(by.frozenOnly.remainingG, 45);
  assert.equal(by.frozenOnly.frozenCount, 3);
  assert.equal(by.frozenOnly.cups, 3);
  assert.deepEqual(by.frozenOnly.alerts, ['low'], '冷凍だけの豆は早めに消費を出さない');
  assert.equal(by.mixed.remainingG, 30);
  assert.equal(by.mixed.roomG, 15);
  assert.equal(by.mixed.frozenOnly, false);
});

test('評価までの時間：分と秒で出す（「記録 437秒」では分からないため。2-8 の23番）', async () => {
  const { recordText } = await import('../js/core/home.js');
  assert.equal(recordText(437), '評価まで 7分17秒');
  assert.equal(recordText(25), '評価まで 25秒');
  assert.equal(recordText(120), '評価まで 2分');
  assert.equal(recordText(null), '');
});

test('暑い日のカード（X16）：アイスで淹れる行き先は、今日の1杯の1位 → 前回と同じ → レシピ帳', async () => {
  const { icedHref, hotText } = await import('../js/core/home.js');
  assert.equal(icedHref({ pickHref: 'brew.html?brew=b1&bean=x&mood=wake' }), 'brew.html?brew=b1&bean=x&mood=wake&iced=1');
  assert.equal(icedHref({ pickHref: 'brew.html?initial=x&bean=x&iced=0' }), 'brew.html?initial=x&bean=x&iced=1', '前の指定を上書きする');
  assert.equal(icedHref({ hasLast: true }), 'brew.html?from=last&iced=1');
  assert.equal(icedHref({}), 'recipes.html');
  assert.match(hotText({ maxC: 31.2, line: 28, placeName: '東京都（新宿）' }), /^東京都（新宿）は、今日の最高気温31.2℃の予報です（線は28℃）。/);
  assert.match(hotText({ maxC: 30, line: 28 }), /^今日の最高気温30℃/);
});

test('在庫アラートの1行の題：1袋は名前だけ、2袋以上は「ほか○袋」', () => {
  const row = (name) => ({ bean: { name } });
  assert.equal(alertTitle([]), '在庫アラート');
  assert.equal(alertTitle([row('マンデリン')]), '在庫アラート：マンデリン');
  assert.equal(alertTitle([row('マンデリン'), row('モカ'), row('ケニア')]), '在庫アラート：マンデリン ほか2袋');
});

test('今日の1杯のボタン：大きいボタンは1つ。提案 → おすすめ → 前回と同じ の順で主役にする（D-190）', () => {
  const pending = { href: 's', what: 'ケニア' };
  const pick = { href: 'p', what: 'モカ' };
  const usual = { href: 'u', what: 'モカ' };
  const last = { href: 'l', what: 'モカ' };
  const base = { hasBeans: true, hasRecipes: true };
  const all = todayActions({ ...base, pending, pick, usual, last });
  assert.equal(all.main.kind, 'suggestion');
  assert.equal(all.main.what, 'ケニア');
  assert.deepEqual(all.quick.map((q) => q.kind), ['pick', 'usual', 'last']);
  const noPending = todayActions({ ...base, pick, usual, last });
  assert.equal(noPending.main.kind, 'pick');
  assert.deepEqual(noPending.quick.map((q) => q.label), ['いつもの1杯', '前回と同じ']);
  const onlyLast = todayActions({ ...base, last });
  assert.equal(onlyLast.main.kind, 'last');
  assert.deepEqual(onlyLast.quick, []);
});

test('今日の1杯のボタン：行き先が同じものは並べない（D-190）', () => {
  const r = todayActions({ hasBeans: true, hasRecipes: true, pick: { href: 'a' }, usual: { href: 'a' }, last: { href: 'b' } });
  assert.deepEqual(r.quick.map((q) => q.href), ['b']);
  const same = todayActions({ hasBeans: true, hasRecipes: true, pick: { href: 'a' }, usual: { href: 'b' }, last: { href: 'b' } });
  assert.deepEqual(same.quick.map((q) => q.kind), ['usual']);
});

test('今日の1杯のボタン：まだ淹れていないときは、次にすることを1つだけ出す（D-190）', () => {
  assert.equal(todayActions({}).main.href, 'bean-edit.html');
  assert.equal(todayActions({ hasBeans: true }).main.href, 'recipe-edit.html');
  assert.equal(todayActions({ hasBeans: true, hasRecipes: true }).main.href, 'recipes.html');
  assert.deepEqual(todayActions({ hasBeans: true, hasRecipes: true }).quick, []);
});

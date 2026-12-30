// 画面への入口（D-190）：入口の一覧（淹れる・豆と在庫・分析・その他）では、1つの機能につき入口は1か所だけにする
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (f) => readFileSync(new URL(f, root), 'utf8');

/** 入口の一覧の行（a.list-row）の行き先 */
const rowsIn = (src) => [...src.matchAll(/class="list-row" href="([^"]+)"/g)].map((m) => m[1]);
const HUBS = ['recipes.html', 'beans.html', 'more.html'];
const analysisHrefs = () => [...read('js/analysis-page.js').matchAll(/['"]([a-z-]+\.html)['"]/g)].map((m) => m[1]);

test('入口の一覧に、同じ行き先が2つ出てこない', () => {
  const all = HUBS.flatMap((f) => rowsIn(read(f)).map((href) => ({ f, href })));
  assert.ok(all.length >= 10, `入口が見つからない（${all.length}）`);
  const seen = new Map();
  for (const { f, href } of all) {
    assert.ok(!seen.has(href), `${href} の入口が ${seen.get(href)} と ${f} の両方にある`);
    seen.set(href, f);
  }
  const analysis = new Set(analysisHrefs());
  for (const { f, href } of all) assert.ok(!analysis.has(href), `${href} の入口が 分析 と ${f} の両方にある`);
});

test('入口を減らしても、どの画面にもどこかから行ける', () => {
  const pages = readdirSync(root).filter((f) => f.endsWith('.html'));
  const src = [...pages.map((f) => [f, read(f)]), ...readdirSync(new URL('js/', root)).filter((f) => f.endsWith('.js')).map((f) => [f, read(`js/${f}`)]), ...readdirSync(new URL('js/core/', root)).map((f) => [f, read(`js/core/${f}`)])];
  for (const page of pages) {
    if (page === 'index.html') continue;
    const own = page.replace('.html', '');
    const from = src.filter(([f, s]) => f !== page && f !== `${own}-page.js` && f !== 'tabs.js' && s.includes(page));
    assert.ok(from.length > 0, `${page} への入口がない`);
  }
});

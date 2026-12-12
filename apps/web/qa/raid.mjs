// 整趟流程的自检：起 Vite、无头 Chrome 打开游戏，照着真人的操作（鼠标点界面上的按钮、键盘翻牌）走一遍：
//   据点 → 出发 → 选路 → 翻牌 → 收手 → 爆牌 → 得手 → 分赃（拿、选牌、上保险）→ 选路 → 撤离 → 奔逃（割肉）→ 结算 → 黑市；
//   再开一趟走到被抓。每一步对一下状态（window.__game.state()），关键画面截图到 apps/web/qa/out/。
// 用法：node apps/web/qa/raid.mjs [--headed] [--size 1600x900] [--lang zh|en] [--out <dir>]
// 牌序用调试接口摆（cheat.stack）：只为了让"爆牌""割肉"这些画面每次都出现；操作本身走的是真实的输入。
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, '..');
const argv = process.argv.slice(2);
const argVal = (flag) => {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : null;
};
const outArg = argVal('--out');
const outDir = outArg ? resolve(process.cwd(), outArg) : join(here, 'out');
mkdirSync(outDir, { recursive: true });

const headed = argv.includes('--headed');
const sizeArg = argVal('--size');
const [width, height] = (sizeArg ?? '1600x900').split('x').map(Number);
const langArg = argVal('--lang');
const langQuery = langArg ? `&lang=${encodeURIComponent(langArg)}` : '';

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error('找不到 Chrome 或 Edge，请设置环境变量 CHROME_PATH');
  return found;
}

const server = await createServer({ root: appRoot, logLevel: 'error', server: { port: 0, host: '127.0.0.1' } });
await server.listen();
const base = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await puppeteer.launch({
  executablePath: findBrowser(),
  headless: !headed,
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--disable-gpu-sandbox', `--window-size=${width},${height}`],
  defaultViewport: { width, height, deviceScaleFactor: 1 },
});

const log = [];
const problems = [];
const shots = [];
let page;

const state = () => page.evaluate(() => window.__game.state());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function idle(extra = 120) {
  await page.waitForFunction(() => window.__game.busy() === false, { timeout: 15000 });
  await sleep(extra);
}
async function shot(name) {
  const file = join(outDir, `${name}.png`);
  await page.screenshot({ path: file });
  shots.push(file);
}
/** 用真的鼠标点界面上带 id 的控件 */
async function click(id) {
  const p = await page.evaluate((i) => window.__game.find(i), id);
  if (!p) throw new Error(`界面上没有 ${id}`);
  if (p.disabled) throw new Error(`${id} 是灰的`);
  await page.mouse.click(p.x + p.width / 2, p.y + p.height / 2);
  await idle();
}
async function key(code) {
  await page.keyboard.press(code);
  await idle();
}
function check(what, ok, detail = '') {
  log.push(`${ok ? '✓' : '✗'} ${what}${detail ? `  (${detail})` : ''}`);
  if (!ok) problems.push(what + (detail ? `: ${detail}` : ''));
}
const cheat = (fn, ...args) => page.evaluate((f, a) => window.__game.cheat[f](...a), fn, args);

/** 在页面里跑：机器人走一步（很朴素的打法：爆牌率过三成四就收手，隔一件拿一件，警戒到 2 或做完 3 间就撤）。返回 true = 到结算了 */
function botStep() {
  const g = window.__game;
  const st = g.state();
  const s = g.raid();
  if (st.screen === 'debrief') return true;
  if (st.screen === 'hideout') return void g.act('start');
  if (s.pending) return void g.act('pending', s.pending.t === 'bustDrop' ? s.pending.uid : s.pending.options[0]);
  if (s.phase === 'route') {
    if (s.cleared >= 1 && (s.heat >= 2 || s.routes.length === 0 || s.cleared >= 3)) return void g.act('extract');
    return void g.act('route', (s.cleared * 2 + s.tier) % s.routes.length);
  }
  if (s.phase === 'loot') {
    const i = s.offer.items.findIndex((x) => x.state === 'pending');
    if (i >= 0) return void g.act(i % 2 === 0 ? 'take' : 'skip', i);
    if (!s.offer.drafted) return void g.act('draft', s.tier % 3);
    return void g.act('proceed');
  }
  if (st.bust > 0.2 && st.bust < 1 && s.revealed === 0 && s.gadgets.peek > 0) return void g.act('gadget', 'peek');
  if (st.bust >= 1 && s.gadgets.bury > 0 && s.draw.length >= 2) return void g.act('gadget', 'bury');
  if (st.row > 0 && st.bust > 0.34) return void g.act('bank');
  if (!g.act('flip')) g.act('bank');
  return false;
}

let exitCode = 0;
try {
  page = await browser.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warn' || m.type() === 'warning') problems.push(`[console.${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
  await page.goto(`${base}/?seed=7&fresh=1&mute=1${langQuery}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__ready === true || typeof window.__error === "string"', { timeout: 60000 });
  const err = await page.evaluate('window.__error ?? null');
  if (err) throw new Error(err);
  await sleep(400);

  // ── 据点 ──
  let s = await state();
  check('开在据点', s.screen === 'hideout' && s.cash === 300, `cash ${s.cash}`);
  await shot('01-hideout');

  // ── 出发、选路 ──
  await click('btn-start');
  s = await state();
  check('出发后是选路', s.screen === 'raid' && s.phase === 'route');
  await shot('02-route');
  await click('btn-route-1');
  s = await state();
  check('进了金库', s.phase === 'room' && s.need > 0 && s.draw === 11, `need ${s.need} draw ${s.draw}`);
  await sleep(700);
  await shot('03-room');

  // ── 翻牌、收手 ──
  check('摆牌', await cheat('stack', ['crowbar', 'stethoscope', 'crowbar', 'quickhands', 'drill']));
  for (let i = 0; i < 4; i++) await key('Space');
  s = await state();
  check('翻了 4 张：噪音 3、进度 2+1+2+(快手 1 + 连携 3 + 手热 1)=10', s.row === 4 && s.noise === 3 && s.gain === 10, `row ${s.row} noise ${s.noise} gain ${s.gain}`);
  await sleep(500);
  await shot('04-flips');
  await click('btn-peek');
  s = await state();
  check('窥视：牌库顶是电钻，噪音 3+3 没过线 → 0%', s.bust === 0, `bust ${s.bust}`);
  await sleep(300);
  await shot('05-peek');
  await key('Enter');
  s = await state();
  check('收手：进度记下了', s.progress === 10 && s.row === 0 && s.turns === 1, `progress ${s.progress}`);

  // ── 爆牌 ──
  check('摆牌', await cheat('stack', ['drill', 'drill', 'crowbar']));
  await key('Space');
  await key('Space');
  s = await state();
  check('两张电钻：噪音正好到上限，下一张爆牌率 > 0', s.noise === 6 && s.bust > 0, `noise ${s.noise} bust ${s.bust}`);
  await shot('06-edge');
  await page.keyboard.press('Space');
  await sleep(520);
  await shot('07-bust');
  await idle(500);
  s = await state();
  check('爆牌：这回合白干、回合照算、钟走完了警戒 +1', s.busts === 1 && s.progress === 10 && s.turns === 2 && s.heat === 1, `busts ${s.busts} progress ${s.progress} turns ${s.turns} heat ${s.heat}`);
  await shot('08-after-bust');

  // ── 得手、分赃 ──
  await cheat('almost', 0);
  await key('Space');
  await idle(900);
  s = await state();
  check('进度够了自动收手 → 分赃', s.phase === 'loot' && s.cleared === 1, `phase ${s.phase}`);
  await shot('09-loot');
  const before = s.deckBust;
  await click('btn-take-0');
  s = await state();
  check('拿了金砖：爆牌率看得见地涨', s.deckBust > before + 0.05 && s.bag > 0, `${(before * 100).toFixed(1)}% → ${(s.deckBust * 100).toFixed(1)}%`);
  await click('btn-skip-1');
  await click('btn-draft-0');
  const firstLoot = await page.evaluate(() => window.__game.raid().cards.find((c) => c.loot).uid);
  await click(`insure-${firstLoot}`);
  const insured = await page.evaluate(() => window.__game.raid().cards.filter((c) => c.insured).length);
  check('金砖锁进了保险箱', insured === 1);
  await sleep(300);
  await shot('10-loot-done');
  await click('btn-proceed');
  s = await state();
  check('回到选路：第 2 层，可以撤了', s.phase === 'route' && s.tier === 1);
  await shot('11-route2');

  // ── 第二间：再拿一件，然后撤 ──
  await click('btn-route-1');
  await cheat('almost', 0);
  await key('Space');
  await idle(900);
  await click('btn-take-0');
  await click('btn-proceed');
  await click('btn-extract');
  s = await state();
  check('叫了撤离：奔逃', s.phase === 'escape' && s.need > 0, `need ${s.need}`);
  await sleep(600);

  // ── 奔逃：翻出赃物、割肉 ──
  check('摆牌', await cheat('stack', ['crowbar', 'gold', 'drill', 'gold']));
  await key('Space');
  await key('Space');
  s = await state();
  check('奔逃：工具牌 1 步，金砖只出声', s.gain === 1 && s.noise === 4, `gain ${s.gain} noise ${s.noise}`);
  await sleep(300);
  await shot('12-escape');
  await key('KeyD');
  s = await state();
  check('割肉：噪音抹掉', s.noise === 1 && s.row === 1, `noise ${s.noise} row ${s.row}`);
  await sleep(500);
  await shot('13-dropped');
  await key('Space');
  await page.keyboard.press('Space');
  await sleep(700);
  s = await state();
  check('翻出金砖要爆：出来"割肉还是认栽"', s.pending === 'bustDrop', `pending ${s.pending}`);
  await shot('14-bustdrop');
  await click('btn-pending-keep');
  await idle(700);
  s = await state();
  check('认栽：这回合白跑', s.progress === 0 && s.turns === 1, `progress ${s.progress} turns ${s.turns}`);
  await cheat('almost', 0);
  await key('Space');
  await idle(1200);
  s = await state();
  check('跑够了：撤出来，结算', s.screen === 'debrief' && s.outcome === 'extracted' && s.settlement.cash > 0, `cash ${s.settlement?.cash}`);
  await shot('15-debrief');
  const cashAfter = s.cash;

  // ── 回据点、黑市 ──
  await click('btn-home');
  s = await state();
  check('回据点：钱到账、新牌入库', s.screen === 'hideout' && s.cash === cashAfter && s.stash >= 2, `cash ${s.cash} stash ${s.stash}`);
  await cheat('cash', 4000);
  await sleep(200);
  for (let i = 0; i < 4; i++) await click(`btn-buy-${i}`);
  await click('btn-buysafe');
  s = await state();
  check('黑市：买了 4 张牌、扩了保险箱', s.stash >= 6, `stash ${s.stash}`);
  await sleep(300);
  await shot('16-hideout-market');

  // ── 存档：刷新之后钱还在 ──
  await page.goto(`${base}/?seed=7&mute=1${langQuery}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__ready === true || typeof window.__error === "string"', { timeout: 60000 });
  s = await state();
  check('不带 fresh 重新打开：是一份新存档还是读到的存档都要起得来', s.screen === 'hideout');

  // ── 再开一趟：走到被抓 ──
  await page.goto(`${base}/?seed=9&fresh=1&mute=1${langQuery}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__ready === true', { timeout: 60000 });
  await sleep(300);
  await click('btn-start');
  await click('btn-route-0');
  await cheat('almost', 0);
  await key('Space');
  await idle(900);
  await click('btn-take-0');
  await click('btn-proceed');
  await click('btn-route-1');
  await cheat('heat', 4);
  await sleep(200);
  await shot('17-high-heat');
  // 两回合都只翻一张就收手：钟走完，警戒到顶
  for (let i = 0; i < 2; i++) {
    await cheat('stack', ['stethoscope']);
    await key('Space');
    await key('Enter');
    await idle(500);
  }
  await idle(1200);
  s = await state();
  check('超时到顶：被抓，没上保险的没收，装备牌也没了', s.screen === 'debrief' && s.outcome === 'caught' && s.settlement.gearLost.length === 1, `outcome ${s.outcome}`);
  await shot('18-caught');

  // ── 机器人连打三趟（动画快进）：把没专门点到的路也走一走——通风管、红房、手法、抛砖引玉、牌库翻空了洗回来 ──
  await page.goto(`${base}/?seed=21&fresh=1&mute=1&fast=1${langQuery}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__ready === true', { timeout: 60000 });
  await cheat('cash', 5000);
  await sleep(100);
  // 买满黑市、把装备栏扩到头：带着一堆牌进去
  for (let i = 0; i < 5; i++) await page.evaluate((k) => window.__game.act('buy', k), i);
  await page.evaluate(() => window.__game.act('buyGear'));
  const outcomes = [];
  for (let raid = 0; raid < 3; raid++) {
    let steps = 0;
    for (; steps < 900; steps++) {
      await page.waitForFunction(() => window.__game.busy() === false, { timeout: 15000 });
      const done = await page.evaluate(botStep);
      if (done === true) break;
    }
    s = await state();
    outcomes.push(`${s.outcome} / ${s.cleared} 间 / 到手 ${s.settlement?.cash ?? '?'} / ${steps} 步`);
    check(`机器人第 ${raid + 1} 趟打到了结算`, s.screen === 'debrief' && (s.outcome === 'extracted' || s.outcome === 'caught'), outcomes[raid]);
    if (raid === 2) {
      await sleep(400);
      await shot('19-bot-debrief');
    }
    await page.evaluate(() => window.__game.act('home'));
    await sleep(120);
  }
} catch (e) {
  problems.push(`[qa] ${e.stack ?? e}`);
  try {
    await shot('99-failure');
  } catch {
    // 截不了就算了
  }
} finally {
  await browser.close();
  await server.close();
}
if (problems.length > 0) exitCode = 1;
console.log(JSON.stringify({ ok: exitCode === 0, log, problems, shots }, null, 2));
process.exit(exitCode);

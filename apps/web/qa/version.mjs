// 版本号的自检（引擎的 tools/buildinfo）：起 Vite、无头 Chrome 打开游戏，看
//   · 页面上有 window.__BUILD__，轮次是仓库根 package.json 里的 round；
//   · /build.json 取得到，和页面里的是同一版；
//   · 角上有版本角标，显示的是 label；
//   · 点一下角标：剪贴板里是完整的版本号，角标上显示「已复制」，游戏里什么都没被点到（据点、金库里各点一次），
//     点完之后键盘照样能翻牌；
//   · ?bare=1 时角标不显示，window.__BUILD__ 照样在。
// 据点、金库各截一张图到 apps/web/qa/out/（看角标压没压到界面）。
// 用法：node apps/web/qa/version.mjs [--headed] [--size 1600x900] [--dist]
//   --dist：不起开发服务器，改看 apps/web/dist/ 里构建好的产物（先 pnpm build）：这时 label 是 <轮次> · <短哈希>。
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer, preview } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, '..');
const outDir = join(here, 'out');
mkdirSync(outDir, { recursive: true });

const argv = process.argv.slice(2);
const headed = argv.includes('--headed');
const dist = argv.includes('--dist');
const sizeArg = argv[argv.indexOf('--size') + 1];
const [width, height] = (argv.includes('--size') && sizeArg ? sizeArg : '1600x900').split('x').map(Number);
const round = JSON.parse(readFileSync(join(appRoot, '..', '..', 'package.json'), 'utf8')).round;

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

if (dist && !existsSync(join(appRoot, 'dist', 'index.html'))) {
  console.error('没有 apps/web/dist/：先 pnpm build');
  process.exit(1);
}
const server = dist
  ? await preview({ root: appRoot, logLevel: 'error', preview: { port: 0, host: '127.0.0.1' } })
  : await createServer({ root: appRoot, logLevel: 'error', server: { port: 0, host: '127.0.0.1' } });
if (!dist) await server.listen();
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 游戏状态（比较用的字符串）。toast 不算：它到时间自己就消失 */
const state = () => page.evaluate(() => JSON.stringify({ ...window.__game.state(), toast: undefined }));
async function idle(extra = 120) {
  await page.waitForFunction(() => window.__game.busy() === false, { timeout: 15000 });
  await sleep(extra);
}
async function open(query) {
  await page.goto(`${base}/?${query}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__ready === true || typeof window.__error === "string"', { timeout: 60000 });
  const err = await page.evaluate('window.__error ?? null');
  if (err) throw new Error(err);
  await sleep(400);
}
async function shot(name) {
  const file = join(outDir, `${name}.png`);
  await page.screenshot({ path: file });
  shots.push(file);
}
function check(what, ok, detail = '') {
  log.push(`${ok ? '✓' : '✗'} ${what}${detail ? `  (${detail})` : ''}`);
  if (!ok) problems.push(what + (detail ? `: ${detail}` : ''));
}
const badge = () =>
  page.evaluate(() => {
    const el = document.querySelector('[data-build-badge]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { text: el.textContent, id: el.dataset.buildBadge, x: r.x, y: r.y, w: r.width, h: r.height };
  });
/** 两份 state() 之间变了的字段 */
function changed(a, b) {
  const x = JSON.parse(a);
  const y = JSON.parse(b);
  return Object.keys(y)
    .filter((k) => JSON.stringify(x[k]) !== JSON.stringify(y[k]))
    .map((k) => `${k}: ${JSON.stringify(x[k])} → ${JSON.stringify(y[k])}`)
    .join('; ');
}
/** 用真的鼠标点角标；返回剪贴板里的东西 */
async function clickBadge(bd) {
  await page.evaluate(() => navigator.clipboard.writeText('').catch(() => {}));
  await page.mouse.click(bd.x + bd.w / 2, bd.y + bd.h / 2);
  await sleep(300);
  return page.evaluate(() => navigator.clipboard.readText().catch((e) => `读不了剪贴板：${e.message}`));
}

let exitCode = 0;
try {
  page = await browser.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warn' || m.type() === 'warning') problems.push(`[console.${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
  await browser.defaultBrowserContext().overridePermissions(base, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);

  // ── 版本号：页面里的、/build.json 里的 ──
  await open('seed=7&fresh=1&mute=1');
  const b = await page.evaluate(() => window.__BUILD__ ?? null);
  check(`window.__BUILD__ 在，轮次是 package.json 里的 ${round}`, b !== null && b.round === round, JSON.stringify(b));
  if (dist) check('构建好的产物：label 是 <轮次> · <短哈希>', b !== null && b.dev === false && b.label === `${b.round} · ${b.commit}${b.dirty ? '*' : ''}`, b?.label);
  const json = await page.evaluate(async () => {
    const r = await fetch(`build.json?t=${Date.now()}`, { cache: 'no-store' });
    return r.ok ? r.json() : null;
  });
  check('/build.json 取得到，和页面里的是同一版', json !== null && json.id === b?.id, json?.id);
  const keys = json === null ? '' : Object.keys(json).sort().join(',');
  check('/build.json 里是 id、round、commit、dirty、builtAt', keys === 'builtAt,commit,dirty,id,round', keys);

  // ── 角标：在据点点一下 ──
  const bd = await badge();
  check('角上有版本角标，显示的是 label', bd !== null && bd.text === b.label && bd.id === b.id, bd?.text);
  await shot('version-hideout');
  const st0 = await state();
  const clip = await clickBadge(bd);
  check('点角标，剪贴板里是完整的版本号', clip === b.id, clip);
  check('角标上显示「已复制」', ((await badge())?.text ?? '').includes('已复制'));
  check('在据点点角标：游戏里什么都没被点到', (await state()) === st0);

  // ── 金库里再点一下；点完键盘照样能翻牌 ──
  const start = await page.evaluate(() => window.__game.find('btn-start'));
  await page.mouse.click(start.x + start.width / 2, start.y + start.height / 2);
  await idle();
  const route = await page.evaluate(() => window.__game.find('btn-route-1'));
  await page.mouse.click(route.x + route.width / 2, route.y + route.height / 2);
  await idle(700);
  const st1 = await state();
  check('进了金库', JSON.parse(st1).phase === 'room', JSON.parse(st1).phase);
  await shot('version-room');
  await clickBadge(bd);
  await sleep(1500); // 等「已复制」退回 label
  check('在金库里点角标：游戏里什么都没被点到', (await state()) === st1, changed(st1, await state()));
  await page.keyboard.press('Space');
  await idle();
  const st2 = JSON.parse(await state());
  check('点过角标之后空格照样翻牌', st2.row === JSON.parse(st1).row + 1, `row ${JSON.parse(st1).row} → ${st2.row}`);

  // ── ?bare=1 ──
  await open('seed=7&fresh=1&mute=1&bare=1');
  check('?bare=1：角标不显示，window.__BUILD__ 照样在', (await badge()) === null && (await page.evaluate(() => window.__BUILD__?.id)) === b.id);
  await shot('version-bare');
} catch (e) {
  problems.push(`[qa] ${e.stack ?? e}`);
  try {
    await shot('99-version-failure');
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

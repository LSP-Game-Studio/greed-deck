// 金砖卡手的游戏入口（index.html）。一张画布，界面全部由显卡画。
// 启动：WebGPU 在不在 → 渲染器 → @greed/game 的 Game（据点 → 一趟行动 → 结算 → 据点……）→ 前几帧画完 → window.__ready。
// 起不来（没有 WebGPU、渲染器报错）时显示 index.html 里那一页 DOM——这是唯一允许的 DOM 回退。
// 存档：localStorage（只存局外）；读不了就放在内存里。声音：WebAudio 现合成，第一次按下之后才出声（?mute=1 静音）。
// 地址参数和调试接口见 packages/game/src/game.ts 开头；调试：window.__game。
// 画质：渲染器按设备选档（引擎的画质档：桌面原样，手机、平板降分辨率和后处理）；?q=low|mid|high 强制某一档。
// 调试参数 ?auto=1：机器人自己打，不用碰键盘鼠标（量帧时间、长时间看画面用）。开局给钱、买满黑市、扩一格装备栏，
//   一趟接一趟地打，不停；要和 ?fresh=1 一起给（存档放内存里，不碰玩家的），?seed= 固定牌序。再加 &steps=N：走 N 步就停在那一刻（截图对比用，最好再加 &fast=1）。
// 版本号：角上一个小角标（<轮次> · <短哈希>，点一下复制），window.__BUILD__ 同一份；?bare=1 时角标不显示。
import type { BuildInfo } from '@dream/buildinfo';
import { mountBuildBadge } from '@dream/buildinfo/badge';
import { Renderer, WebGpuUnavailableError, createGpuContext } from '@dream/engine';
import { language, missing, pickLanguage, setLanguage, t } from '@dream/i18n';
import { Game, NullSound, SynthSound, memoryKv } from '@greed/game';
import type { GameApi, KeyValue } from '@greed/game';
import en from '../../../locales/en.json';

/** 机器人走一步（照 apps/web/qa/raid.mjs 的打法，收手放宽到爆牌率过五成：一排摆得更长） */
function autoStep(g: GameApi, first: boolean): void {
  const st = g.state();
  const s = g.raid();
  if (st.screen === 'debrief') return void g.act('home');
  if (st.screen === 'hideout') {
    if (first) {
      g.cheat.cash(5000);
      for (let i = 0; i < 5; i++) g.act('buy', i);
      g.act('buyGear');
    }
    return void g.act('start');
  }
  if (s === null) return;
  if (s.pending) return void g.act('pending', s.pending.t === 'bustDrop' ? s.pending.uid : (s.pending.options[0] ?? -1));
  if (s.phase === 'route') {
    if (s.cleared >= 1 && (s.heat >= 2 || s.routes.length === 0 || s.cleared >= 3)) return void g.act('extract');
    return void g.act('route', (s.cleared * 2 + s.tier) % s.routes.length);
  }
  if (s.phase === 'loot' && s.offer !== null) {
    const i = s.offer.items.findIndex((x) => x.state === 'pending');
    if (i >= 0) return void g.act(i % 2 === 0 ? 'take' : 'skip', i);
    if (!s.offer.drafted) return void g.act('draft', s.tier % 3);
    return void g.act('proceed');
  }
  const bust = Number(st.bust);
  if (bust > 0.2 && bust < 1 && s.revealed === 0 && s.gadgets.peek > 0) return void g.act('gadget', 'peek');
  if (bust >= 1 && s.gadgets.bury > 0 && s.draw.length >= 2) return void g.act('gadget', 'bury');
  if (s.row.length > 0 && bust > 0.5) return void g.act('bank');
  if (!g.act('flip')) g.act('bank');
}

declare global {
  interface Window {
    __ready?: boolean;
    __error?: string;
    __game?: GameApi;
    __i18n?: { language: typeof language; missing: typeof missing };
  }
}

function readStoredLang(): string | null {
  try {
    return localStorage.getItem('lsp-lang');
  } catch {
    return null;
  }
}

function saveStoredLang(code: string): void {
  try {
    localStorage.setItem('lsp-lang', code);
  } catch {
    // 隐私模式或禁用了存储：不存也行
  }
}

const initParams = new URLSearchParams(location.search);
const lang = pickLanguage({
  search: location.search,
  stored: readStoredLang(),
  preferred: navigator.languages,
  supported: ['zh', 'en'],
  fallback: 'en',
});
if (initParams.has('lang')) saveStoredLang(lang);
setLanguage(lang, { en });
window.__i18n = { language, missing };
document.documentElement.lang = lang === 'zh' ? 'zh-Hans' : 'en';
document.title = t('金砖卡手');

/** 构建时注入（vite.config.ts 的 buildInfo 插件）：这一版的版本号 */
declare const __BUILD__: BuildInfo;
// 角上的版本号（点一下复制完整的版本号）；同时挂到 window.__BUILD__。?bare=1 时不显示
mountBuildBadge(__BUILD__, { corner: 'br', copiedText: t('已复制') });

function fail(title: string, text: string, detail = ''): void {
  const box = document.getElementById('fallback')!;
  document.getElementById('fallback-title')!.textContent = title;
  document.getElementById('fallback-text')!.textContent = text;
  document.getElementById('fallback-detail')!.textContent = detail;
  box.classList.add('on');
  (document.getElementById('view') as HTMLCanvasElement).style.display = 'none';
  window.__error = t('{title}：{text}', { title, text }) + (detail ? `\n${detail}` : '');
}

/** localStorage；用不了（隐私模式、被禁）就放在内存里 */
function browserKv(): KeyValue {
  try {
    const k = '__greed_probe';
    window.localStorage.setItem(k, '1');
    window.localStorage.removeItem(k);
    return window.localStorage;
  } catch {
    return memoryKv();
  }
}

async function boot(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const canvas = document.getElementById('view') as HTMLCanvasElement;
  let renderer: Renderer;
  try {
    const gpu = await createGpuContext(canvas);
    // 画质档：桌面选 high（什么都不动），手机 low、平板 mid；?q=low|mid|high、sr=、rt=compact|full、dr=0 可以强制
    renderer = await Renderer.create(gpu, {
      autoResize: true,
      quality: 'auto',
      qualityParams: params,
      onError: (m) => {
        console.error(m);
        if (window.__ready !== true) fail(t('画面起不来'), t('渲染器报错了。'), m);
      },
    });
  } catch (e) {
    if (e instanceof WebGpuUnavailableError) fail(t('这个浏览器不支持 WebGPU'), t('请用新版的 Chrome / Edge（桌面版 113 以上）打开。'), e.message);
    else fail(t('画面起不来'), t('渲染器没能启动。'), String((e as Error)?.stack ?? e));
    return;
  }
  const sound = params.get('mute') === '1' ? new NullSound() : new SynthSound();
  const game = await Game.create({ renderer, canvas, kv: params.get('fresh') === '1' ? memoryKv() : browserKv(), sound, params });
  const api = game.api();
  window.__game = api;
  // 机器人开局给自己加钱：只在 ?fresh=1（存档放在内存里）时才开，线上带着 ?auto=1 打开动不了玩家的存档
  const auto = params.get('auto') === '1' && params.get('fresh') === '1';
  let autoLeft = auto ? Number(params.get('steps') ?? Infinity) : 0;
  let autoFirst = true;
  const loop = (now: number): void => {
    if (autoLeft > 0 && !api.busy()) {
      autoStep(api, autoFirst);
      autoFirst = false;
      autoLeft--;
    }
    game.frame(now);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  await game.ready;
  window.__ready = true;
}

boot().catch((e) => fail(t('启动失败'), t('出了点意外。'), String((e as Error)?.stack ?? e)));

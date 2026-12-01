// 金砖卡手的游戏入口（index.html）。一张画布，界面全部由显卡画。
// 启动：WebGPU 在不在 → 渲染器 → @greed/game 的 Game（据点 → 一趟行动 → 结算 → 据点……）→ 前几帧画完 → window.__ready。
// 起不来（没有 WebGPU、渲染器报错）时显示 index.html 里那一页 DOM——这是唯一允许的 DOM 回退。
// 存档：localStorage（只存局外）；读不了就放在内存里。声音：WebAudio 现合成，第一次按下之后才出声（?mute=1 静音）。
// 地址参数和调试接口见 packages/game/src/game.ts 开头；调试：window.__game。
import { Renderer, WebGpuUnavailableError, createGpuContext } from '@dream/engine';
import { Game, NullSound, SynthSound, memoryKv } from '@greed/game';
import type { GameApi, KeyValue } from '@greed/game';

declare global {
  interface Window {
    __ready?: boolean;
    __error?: string;
    __game?: GameApi;
  }
}

function fail(title: string, text: string, detail = ''): void {
  const box = document.getElementById('fallback')!;
  document.getElementById('fallback-title')!.textContent = title;
  document.getElementById('fallback-text')!.textContent = text;
  document.getElementById('fallback-detail')!.textContent = detail;
  box.classList.add('on');
  (document.getElementById('view') as HTMLCanvasElement).style.display = 'none';
  window.__error = `${title}：${text}${detail ? `\n${detail}` : ''}`;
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
    renderer = await Renderer.create(gpu, {
      autoResize: true,
      onError: (m) => {
        console.error(m);
        if (window.__ready !== true) fail('画面起不来', '渲染器报错了。', m);
      },
    });
  } catch (e) {
    if (e instanceof WebGpuUnavailableError) fail('这个浏览器不支持 WebGPU', '请用新版的 Chrome / Edge（桌面版 113 以上）打开。', e.message);
    else fail('画面起不来', '渲染器没能启动。', String((e as Error)?.stack ?? e));
    return;
  }
  const sound = params.get('mute') === '1' ? new NullSound() : new SynthSound();
  const game = await Game.create({ renderer, canvas, kv: params.get('fresh') === '1' ? memoryKv() : browserKv(), sound, params });
  window.__game = game.api();
  const loop = (now: number): void => {
    game.frame(now);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  await game.ready;
  window.__ready = true;
}

boot().catch((e) => fail('启动失败', '出了点意外。', String((e as Error)?.stack ?? e)));

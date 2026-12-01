import { describe, expect, it } from 'vitest';
import { cell, createUi, fixedMeasure } from '@dream/ui';
import type { Rgba, Ui } from '@dream/ui';
import { bank, cardOf, chooseRoute, createMeta, extract, flip, proceed, settleRaid, startRaid, takeLoot } from '@greed/kernel';
import type { RaidState } from '@greed/kernel';
import { buildHud } from './hud';
import type { HudHost } from './hud';

// 界面树在 Node 里搭一遍：每个画面都搭得出来、该有的按钮都在、该灰的是灰的。量字用确定的替身，不碰 GPU
function host(over: Partial<HudHost> = {}): HudHost {
  const white: Rgba = [1, 1, 1, 1];
  return {
    screen: 'hideout',
    meta: createMeta(5),
    raid: null,
    settlement: null,
    cells: { noise: cell(0), noiseColor: cell<Rgba>(white), progress: cell(0), progressTrail: cell(0) },
    toast: null,
    locked: false,
    act: () => {},
    ...over,
  };
}

function show(h: HudHost): Ui {
  const ui = createUi({ measure: fixedMeasure, glyphs: '0123456789', sprites: {} });
  ui.resize(1600, 900, 1);
  ui.render(buildHud(h));
  ui.draw();
  return ui;
}

function stack(s: RaidState, ...ids: string[]): void {
  const pool = [...s.draw];
  const top: number[] = [];
  for (const id of ids) {
    const i = pool.findIndex((u) => cardOf(s, u).id === id);
    top.push(pool.splice(i, 1)[0]!);
  }
  s.draw = [...pool, ...top.reverse()];
}

const PERCENT = new RegExp('^[0-9]+%$');

describe('界面', () => {
  it('据点：出发、黑市、门路', () => {
    const ui = show(host());
    expect(ui.find('btn-start')).not.toBeNull();
    expect(ui.find('btn-buy-0')).not.toBeNull();
    // 开局 $300 买不起保险箱
    expect(ui.find('btn-buysafe')?.disabled).toBe(true);
  });

  it('选路：三条路；没做完一间房不能撤', () => {
    const h = host({ screen: 'raid' });
    h.raid = startRaid(h.meta);
    const ui = show(h);
    for (const id of ['btn-route-0', 'btn-route-1', 'btn-route-2']) expect(ui.find(id)?.disabled).toBe(false);
    expect(ui.find('btn-extract')?.disabled).toBe(true);
  });

  it('房间里：两边的面板不压住中间的台面；没翻牌不能收手；爆牌率是个数', () => {
    const h = host({ screen: 'raid' });
    const s = (h.raid = startRaid(h.meta));
    chooseRoute(s, 1);
    let ui = show(h);
    const turn = ui.find('hud-turn')!;
    const deck = ui.find('hud-deck')!;
    expect(turn.x + turn.width).toBeLessThanOrEqual(330);
    expect(deck.x).toBeGreaterThanOrEqual(1270);
    expect(ui.find('btn-flip')?.disabled).toBe(false);
    expect(ui.find('btn-bank')?.disabled).toBe(true);
    stack(s, 'drill', 'drill');
    flip(s);
    flip(s);
    ui = show(h);
    expect(ui.find('btn-bank')?.disabled).toBe(false);
    expect(ui.find('hud-noise')?.text).toBe('6');
    expect(ui.find('hud-bust')?.text).toMatch(PERCENT);
    expect(ui.find('hud-bust')?.text).not.toBe('0%');
  });

  it('分赃：拿 / 不要、三选一、保险箱、继续；每件赃物都标着爆牌率会涨到多少', () => {
    const h = host({ screen: 'raid' });
    const s = (h.raid = startRaid(h.meta));
    chooseRoute(s, 1);
    s.room!.progress = s.room!.spec.need;
    bank(s);
    const ui = show(h);
    for (const id of ['btn-take-0', 'btn-skip-0', 'btn-draft-0', 'btn-draft-2', 'btn-proceed', 'panel-safe']) expect(ui.find(id), id).not.toBeNull();
    expect(ui.find('loot-after-0')?.text).toMatch(PERCENT);
  });

  it('奔逃：翻出赃物要爆 → 割肉还是认栽', () => {
    const h = host({ screen: 'raid' });
    const s = (h.raid = startRaid(h.meta));
    chooseRoute(s, 1);
    s.room!.progress = s.room!.spec.need;
    bank(s);
    takeLoot(s, 0);
    proceed(s);
    extract(s);
    let ui = show(h);
    expect(ui.find('btn-drop')?.disabled).toBe(true);
    stack(s, 'drill', 'crowbar', 'gold');
    flip(s);
    flip(s);
    flip(s);
    expect(s.pending?.t).toBe('bustDrop');
    ui = show(h);
    expect(ui.find('btn-pending-drop')).not.toBeNull();
    expect(ui.find('btn-pending-keep')).not.toBeNull();
  });

  it('结算：到手多少', () => {
    const h = host({ screen: 'raid' });
    const s = (h.raid = startRaid(h.meta));
    chooseRoute(s, 1);
    s.room!.progress = s.room!.spec.need;
    bank(s);
    takeLoot(s, 0);
    proceed(s);
    extract(s);
    s.room!.progress = s.room!.spec.need;
    bank(s);
    h.settlement = settleRaid(h.meta, s);
    h.screen = 'debrief';
    const ui = show(h);
    expect(ui.find('debrief-cash')?.text).toBe(`$${h.settlement.cash}`);
    expect(ui.find('btn-home')).not.toBeNull();
  });
});

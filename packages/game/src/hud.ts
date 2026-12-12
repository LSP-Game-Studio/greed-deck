// 界面：@dream/ui 搭、显卡画（整页没有 DOM 元素）。这里只把 Game 的状态变成一棵界面树；点了什么都交回 Game.act。
//   据点    出战配置（班底 + 装备牌）、黑市、升级、规则说明
//   行动中  上：房间 / 进度 / 巡逻钟、警戒、包里的东西；左：这一回合（噪音表、下一张爆牌率、手热）；
//           右：牌库构成（算牌用）；下：翻牌 / 收手 / 手法
//   选路、分赃、待定的选择（抛砖引玉、奔逃割肉）、结算：盖在台子上面的面板
// 每帧在变的数（噪音条、进度条）是 Cell：改了只改实例行，不对账、不布局；别的在 Game 每做一步之后整棵重建。
import { isSourceLanguage, t } from '@dream/i18n';
import { bar, box, col, row, scroll, spacer, text } from '@dream/ui';
import type { Cell, Layout, Look, Rgba, UiNode } from '@dream/ui';
import {
  CREW_DECK,
  KIND_NAME,
  META_LIMITS,
  PRICES,
  bagLoot,
  bagValue,
  canAbort,
  canBank,
  canDrop,
  canExtract,
  canFlip,
  canInsure,
  canUse,
  capNow,
  cardDef,
  cardOf,
  deckBustRate,
  deckTotals,
  describe,
  describeLoot,
  escapeSpec,
  gadgetPrice,
  gearSlotPrice,
  insuredCount,
  lootDef,
  lootValue,
  nextBustChance,
  previewTake,
  safeSlotPrice,
  statsOf,
  streakBonus,
} from '@greed/kernel';
import type { CardInst, GadgetId, Meta, RaidState, RoomSpec, Settlement } from '@greed/kernel';
import { C, KIND_UI, LOOT_UI, font, money, pct, riskColor } from './theme';

export type Screen = 'hideout' | 'raid' | 'debrief';

export interface HudCells {
  noise: Cell<number>;
  noiseColor: Cell<Rgba>;
  progress: Cell<number>;
  /** 这一回合攒的进度（算上的话进度条到哪） */
  progressTrail: Cell<number>;
  /** 噪音和爆牌率那两个大数字：牌落地时鼓一下（1 = 原样） */
  pop: Cell<number>;
}

/** 界面要看的东西、能做的事 */
export interface HudHost {
  screen: Screen;
  meta: Meta;
  raid: RaidState | null;
  settlement: Settlement | null;
  cells: HudCells;
  toast: { text: string; color: Rgba } | null;
  /** 动画没放完：按钮先不让点 */
  locked: boolean;
  act(name: string, arg?: number | string): void;
}

/** 爆牌率预览用的"典型翻几张" */
export const PREVIEW_FLIPS = 5;

function roomTag(type: RoomSpec['type']): { name: string; color: Rgba } {
  switch (type) {
    case 'patrol':
      return { name: t('巡逻哨'), color: C.cyan };
    case 'vault':
      return { name: t('金库'), color: C.gold };
    case 'laser':
      return { name: t('激光'), color: C.violet };
    case 'red':
      return { name: t('红房'), color: C.red };
    case 'vent':
      return { name: t('通风管'), color: C.green };
    case 'escape':
      return { name: t('奔逃'), color: C.orange };
  }
}

function draftName(q: RoomSpec['draft']): string {
  switch (q) {
    case 'common':
      return t('普通货');
    case 'good':
      return t('好货');
    case 'great':
      return t('极品');
  }
}

function gadgetMeta(id: GadgetId): { name: string; hint: string; key: string } {
  switch (id) {
    case 'peek':
      return { name: t('窥视'), hint: t('亮出牌库顶的一张'), key: '1' };
    case 'bury':
      return { name: t('压底'), hint: t('把牌库顶压到最底下'), key: '2' };
    case 'muffle':
      return { name: t('消音'), hint: t('本回合噪音上限 +3'), key: '3' };
  }
}

// ───────────────────────── 小零件 ─────────────────────────

function T(s: string, size: number, color: Rgba = C.ink, weight = 400, extra: { key?: string; id?: string; wrap?: boolean; align?: 'start' | 'center' | 'end'; maxLines?: number; layout?: Layout } = {}): UiNode {
  return text(s, { font: font(size, weight), color, ...extra });
}

function panel(props: { id?: string; key?: string; layout?: Layout; look?: Look }, children: readonly UiNode[]): UiNode {
  return col({ ...props, layout: { padding: 14, gap: 8, ...props.layout }, look: { fill: C.panel, radius: 14, border: { width: 1.5, color: C.edge }, shadow: { blur: 18, y: 6, color: [0, 0, 0, 0.45] }, ...props.look } }, children);
}

interface ButtonOpts {
  kind?: 'primary' | 'danger' | 'plain' | 'ghost' | 'good';
  disabled?: boolean;
  w?: number | `${number}%`;
  h?: number;
  size?: number;
  padX?: number;
  sub?: string;
  key?: string;
  grow?: number;
  tip?: string;
}

function button(id: string, label: string, onTap: () => void, o: ButtonOpts = {}): UiNode {
  const kind = o.kind ?? 'plain';
  const fill = kind === 'primary' ? C.gold : kind === 'danger' ? C.redDark : kind === 'good' ? C.greenDark : kind === 'ghost' ? C.clear : C.button;
  const hover = kind === 'primary' ? ([1, 0.72, 0.16, 1] as Rgba) : kind === 'danger' ? ([0.32, 0.03, 0.02, 1] as Rgba) : kind === 'good' ? ([0.02, 0.16, 0.06, 1] as Rgba) : C.buttonHover;
  const ink = o.disabled === true ? C.disabledInk : kind === 'primary' ? C.goldInk : C.ink;
  const edge = kind === 'primary' ? C.goldDark : kind === 'danger' ? C.red : kind === 'good' ? C.green : C.edgeBright;
  const kids: UiNode[] = [T(label, o.size ?? 17, ink, 700, { wrap: false })];
  if (o.sub !== undefined) kids.push(T(o.sub, 12, o.disabled === true ? C.disabledInk : kind === 'primary' ? C.goldInk : C.inkSoft, 400, { wrap: false }));
  return col(
    {
      id,
      key: o.key ?? id,
      layout: { width: o.w ?? 'auto', height: o.h ?? 46, padding: [0, o.padX ?? 18], align: 'center', justify: 'center', gap: 1, shrink: 0, ...(o.grow !== undefined ? { grow: o.grow } : {}) },
      look: { fill, radius: 10, border: { width: 1.5, color: edge } },
      states: { hover: { fill: hover }, press: { fill: C.buttonPress }, disabled: { fill: C.disabled, border: { width: 1.5, color: C.edge } } },
      ...(o.disabled === true ? { disabled: true } : {}),
      onTap,
      ...(o.tip !== undefined ? { tooltip: () => tipBox([T(o.tip!, 14, C.ink)]) } : {}),
    },
    kids,
  );
}

function tipBox(children: readonly UiNode[]): UiNode {
  return col({ layout: { padding: 12, gap: 4, maxWidth: 300 }, look: { fill: C.panelSolid, radius: 10, border: { width: 1.5, color: C.edgeBright }, shadow: { blur: 14, y: 4, color: [0, 0, 0, 0.6] } } }, children);
}

function tag(label: string, color: Rgba, size = 12): UiNode {
  return box({ layout: { padding: [2, 8], shrink: 0 }, look: { fill: [color[0], color[1], color[2], 0.2], radius: 6, border: { width: 1, color } } }, [T(label, size, color, 700, { wrap: false })]);
}

function pips(n: number, filled: number, on: Rgba, off: Rgba, size = 18): UiNode {
  const kids: UiNode[] = [];
  for (let i = 0; i < n; i++) kids.push(box({ key: `p${i}`, layout: { width: size, height: size }, look: { fill: i < filled ? on : off, radius: size / 2, border: { width: 1.5, color: i < filled ? on : C.edge } } }));
  return row({ layout: { gap: 6, align: 'center' } }, kids);
}

function stat(label: string, value: string, color: Rgba = C.ink, size = 20): UiNode {
  return col({ layout: { gap: 0 } }, [T(label, 12, C.inkSoft), T(value, size, color, 700, { wrap: false })]);
}

function hr(): UiNode {
  return box({ layout: { height: 1 }, look: { fill: C.edge } });
}

/** 一张牌的说明（提示框里用） */
function toolTip(id: string, up: boolean): UiNode {
  const d = cardDef(id);
  const st = statsOf(d, up);
  const lines = describe(d, up);
  return tipBox([
    row({ layout: { gap: 8, align: 'center' } }, [T(t(d.name) + (up ? '+' : ''), 17, up ? C.gold : C.ink, 700), tag(t(KIND_NAME[d.kind]), KIND_UI[d.kind])]),
    T(t('噪音 {noise} · 进度 {progress}', { noise: st.noise, progress: st.progress }), 14, C.inkSoft),
    ...lines.map((l, i) => T(l, 14, C.ink, 400, { key: `l${i}` })),
  ]);
}

function lootTip(c: { id: string; value: number }): UiNode {
  const l = lootDef(c.id);
  return tipBox([T(t(l.name), 17, LOOT_UI[c.id] ?? C.ink, 700), T(t('噪音 {noise} · 值 {value}', { noise: l.noise, value: money(c.value) }), 14, C.inkSoft), ...describeLoot(l).map((s, i) => T(s, 14, C.ink, 400, { key: `l${i}` }))]);
}

/** 界面上的一张工具牌（分赃的三选一、黑市、仓库） */
function toolCard(id: string, up: boolean, o: { key: string; w?: number; footer?: readonly UiNode[]; onTap?: () => void; tapId?: string; dim?: boolean; picked?: boolean }): UiNode {
  const d = cardDef(id);
  const st = statsOf(d, up);
  const color = KIND_UI[d.kind];
  const lines = describe(d, up);
  return col(
    {
      key: o.key,
      ...(o.tapId !== undefined ? { id: o.tapId } : {}),
      layout: { width: o.w ?? 196, padding: 0, gap: 0, shrink: 0 },
      look: { fill: C.panelSolid, radius: 12, border: { width: o.picked === true ? 3 : 1.5, color: o.picked === true ? C.gold : color }, opacity: o.dim === true ? 0.45 : 1 },
      ...(o.onTap !== undefined ? { onTap: o.onTap, states: { hover: { fill: C.panelLight, border: { width: 3, color: C.white } }, press: { fill: C.buttonPress } } } : {}),
    },
    [
      box({ layout: { height: 6 }, look: { fill: color, radius: 3 } }),
      col({ layout: { padding: [8, 12, 10, 12], gap: 6 } }, [
        row({ layout: { gap: 6, align: 'center' } }, [
          T(t(d.name) + (up ? '+' : ''), isSourceLanguage() ? 18 : 15, up ? C.gold : C.ink, 700, { wrap: false }),
          spacer(),
          tag(t(KIND_NAME[d.kind]), color, isSourceLanguage() ? 12 : 11),
        ]),
        row({ layout: { gap: isSourceLanguage() ? 10 : 7 } }, [
          T(t('噪音 {noise}', { noise: st.noise }), isSourceLanguage() ? 14 : 13, st.noise >= 3 ? C.red : st.noise <= 0 ? C.green : C.orange, 700, { wrap: false }),
          T(t('进度 {progress}', { progress: st.progress }), isSourceLanguage() ? 14 : 13, C.ink, 700, { wrap: false }),
          ...(st.dist > 0 ? [T(t('步 +{dist}', { dist: st.dist }), isSourceLanguage() ? 14 : 13, C.green, 700, { wrap: false })] : []),
        ]),
        col({ layout: { gap: 2, minHeight: 58 } }, lines.length > 0 ? lines.map((l, i) => T(l, 13, C.inkSoft, 400, { key: `l${i}` })) : [T(t('朴实的工具'), 13, C.inkDim)]),
        ...(o.footer ?? []),
      ]),
    ],
  );
}

/** 界面上的一件战利品 */
function lootCard(id: string, value: number, o: { key: string; footer?: readonly UiNode[]; dim?: boolean; broken?: boolean }): UiNode {
  const l = lootDef(id);
  const color = LOOT_UI[id] ?? C.ink;
  return col({ key: o.key, layout: { width: 232, padding: 0, gap: 0, shrink: 1 }, look: { fill: C.panelSolid, radius: 12, border: { width: 1.5, color }, opacity: o.dim === true ? 0.5 : 1 }, tooltip: () => lootTip({ id, value }) }, [
    box({ layout: { height: 6 }, look: { fill: color, radius: 3 } }),
    col({ layout: { padding: [8, 12, 10, 12], gap: 6 } }, [
      row({ layout: { gap: 6, align: 'center' } }, [T(t(l.name), 18, color, 700, { wrap: false }), spacer(), T(money(value), 18, C.gold, 700, { wrap: false })]),
      row({ layout: { gap: 10, align: 'center' } }, [T(t('噪音 {noise}', { noise: l.noise }), 14, C.red, 700), ...(l.fragile ? [tag(o.broken === true ? t('碎了') : t('易碎'), C.cyan)] : [])]),
      ...(o.footer ?? []),
    ]),
  ]);
}

function cardName(c: CardInst): string {
  return c.loot ? t(lootDef(c.id).name) : t(cardDef(c.id).name) + (c.up ? '+' : '');
}

function cardColor(c: CardInst): Rgba {
  return c.loot ? (LOOT_UI[c.id] ?? C.red) : KIND_UI[cardDef(c.id).kind];
}

// ───────────────────────── 行动中 ─────────────────────────

function topBar(h: HudHost, s: RaidState): UiNode {
  const room = s.room;
  const kids: UiNode[] = [];
  if (room !== null) {
    const spec = room.spec;
    const tg = roomTag(spec.type);
    const left = spec.clock - room.turns;
    const escaping = spec.type === 'escape';
    kids.push(
      panel({ key: 'room', id: 'hud-room', layout: { width: 440, gap: 6 } }, [
        row({ layout: { gap: 8, align: 'center' } }, [
          T(t(spec.name), 22, C.ink, 700, { wrap: false }),
          tag(tg.name, tg.color),
          spacer(),
          T(escaping ? t('做完了 {n} 间', { n: s.cleared }) : t('第 {tier} / {total} 层', { tier: Math.min(s.tier + 1, s.tuning.tiers), total: s.tuning.tiers }), 13, C.inkSoft),
        ]),
        row({ layout: { gap: 10, align: 'center' } }, [
          T(escaping ? t('步数') : t('进度'), 14, C.inkSoft),
          bar(h.cells.progress, { trail: h.cells.progressTrail, fill: escaping ? C.orange : C.gold, back: C.buttonPress, radius: 7, layout: { grow: 1, height: 14 } }),
          T(`${room.progress}${s.turn.gain > 0 ? ` +${s.turn.gain}` : ''} / ${spec.need}`, 17, C.ink, 700, { id: 'hud-progress', wrap: false }),
        ]),
        row({ layout: { gap: 10, align: 'center' } }, [
          T(t('巡逻钟'), 14, C.inkSoft),
          pips(spec.clock, Math.max(0, left), C.cyan, C.buttonPress, 14),
          left > 0
            ? T(t('还剩 {left} 回合（含这回合）', { left }), 14, left === 1 ? C.orange : C.inkSoft, left === 1 ? 700 : 400, { id: 'hud-clock' })
            : T(t('超时！每回合警戒 +1'), 14, C.red, 700, { id: 'hud-clock' }),
        ]),
      ]),
    );
  } else kids.push(box({ key: 'room', layout: { width: 440 } }));
  const leftHeat = s.tuning.maxHeat - s.heat;
  kids.push(
    panel({ key: 'heat', id: 'hud-heat', layout: { gap: 6, align: 'center', padding: [10, 22] }, look: { border: { width: 1.5, color: s.heat >= 3 ? C.red : C.edge } } }, [
      T(t('警 戒'), 14, s.heat >= 3 ? C.red : C.inkSoft, 700),
      pips(s.tuning.maxHeat, s.heat, C.red, C.redDeep, 22),
      T(leftHeat <= 1 ? t('再一格就被抓！') : t('再 {n} 格被抓', { n: leftHeat }), 13, leftHeat <= 2 ? C.red : C.inkSoft, leftHeat <= 2 ? 700 : 400),
    ]),
  );
  const bag = bagLoot(s);
  kids.push(
    panel({ key: 'bag', id: 'hud-bag', layout: { width: 440, gap: 6 } }, [
      row({ layout: { gap: 18, align: 'end' } }, [
        stat(t('包里的赃物'), `${money(bagValue(s))}`, C.gold, 22),
        stat(t('件数'), `${bag.length}`, C.ink),
        stat(t('顺手现金'), money(s.pocket), C.green),
        spacer(),
        stat(t('保险箱'), `${insuredCount(s)} / ${s.safeSlots}`, C.cyan),
      ]),
      T(t('被抓：没上保险的赃物、新牌、带来的装备牌全部没收'), 12, C.inkDim),
    ]),
  );
  return row({ key: 'top', layout: { inset: { left: 16, right: 16, top: 14 }, justify: 'between', align: 'start' } }, kids);
}

function turnPanel(h: HudHost, s: RaidState): UiNode {
  const cap = capNow(s);
  const tu = s.turn;
  const p = nextBustChance(s);
  const nextPos = s.row.length + 1;
  const hot = streakBonus(nextPos, s.tuning);
  const escaping = s.phase === 'escape';
  const topKnown = s.revealed > 0 && s.draw.length > 0 ? cardOf(s, s.draw[s.draw.length - 1]!) : null;
  const rowLines: UiNode[] = s.row.map((uid, i) => {
    const c = cardOf(s, uid);
    const n = tu.rowNoise[i] ?? 0;
    const g = tu.rowGain[i] ?? 0;
    return row({ key: `r${uid}`, layout: { gap: 6, align: 'center' }, ...(c.loot ? {} : { tooltip: () => toolTip(c.id, c.up) }) }, [
      box({ layout: { width: 8, height: 8, shrink: 0 }, look: { fill: cardColor(c), radius: 4 } }),
      T(`${i + 1}. ${cardName(c)}`, 13, c.loot ? cardColor(c) : C.ink, c.loot ? 700 : 400, { wrap: false, layout: { grow: 1, shrink: 1 } }),
      T(n > 0 ? t('噪+{n}', { n }) : n < 0 ? t('噪{n}', { n }) : '', 12, n > 0 ? C.orange : C.green, 700, { wrap: false }),
      T(g > 0 ? `+${g}` : '', 12, C.gold, 700, { wrap: false }),
    ]);
  });
  const hotLine =
    hot > 0
      ? escaping
        ? t('手热：下一张（第 {n} 张）工具牌 步 +{hot}', { n: nextPos, hot })
        : t('手热：下一张（第 {n} 张）工具牌 进度 +{hot}', { n: nextPos, hot })
      : escaping
        ? t('手热：第 4 张起每张工具牌 步 +1，第 6 张起 +2')
        : t('手热：第 4 张起每张工具牌 进度 +1，第 6 张起 +2');
  return panel({ key: 'turn', id: 'hud-turn', layout: { inset: { left: 16, top: 138 }, width: 300, gap: 8 } }, [
    row({ layout: { align: 'end', gap: 8 } }, [T(t('本回合噪音'), 14, C.inkSoft), spacer(), text(`${tu.noise}`, { id: 'hud-noise', font: font(34, 700), color: riskColor(tu.noise / Math.max(1, cap)), wrap: false, scale: h.cells.pop }), T(`/ ${cap}`, 18, C.inkSoft, 700, { wrap: false })]),
    bar(h.cells.noise, { fill: h.cells.noiseColor, back: C.buttonPress, radius: 8, layout: { height: 16 } }),
    row({ layout: { align: 'center', gap: 8 } }, [T(escaping ? t('这回合攒的步') : t('这回合攒的进度'), 14, C.inkSoft), spacer(), T(`+${tu.gain}`, 24, C.gold, 700, { id: 'hud-gain', wrap: false })]),
    hr(),
    row({ layout: { align: 'center', gap: 8 } }, [
      col({ layout: { gap: 0 } }, [
        T(t('下一张爆牌率'), 14, C.inkSoft),
        T(topKnown !== null ? t('牌库顶亮着：{card}', { card: cardName(topKnown) }) : t('牌库还剩 {n} 张', { n: s.draw.length > 0 ? s.draw.length : s.discard.length }), 12, topKnown !== null ? C.cyan : C.inkDim),
      ]),
      spacer(),
      text(pct(p), { id: 'hud-bust', font: font(38, 700), color: riskColor(p), wrap: false, scale: h.cells.pop }),
    ]),
    T(hotLine, 12, hot > 0 ? C.orange : C.inkDim, hot > 0 ? 700 : 400),
    ...(tu.capBonus > 0 ? [T(t('上限已抬高 +{n}', { n: tu.capBonus }), 12, C.cyan, 700)] : []),
    ...(tu.silenceNextLoot ? [T(t('走私夹层：下一张赃物不出声'), 12, C.gold, 700)] : []),
    ...(tu.bustShield ? [T(t('烟雾弹：这回合爆了也不丢进度'), 12, C.green, 700)] : []),
    ...(rowLines.length > 0 ? [hr(), ...rowLines] : []),
  ]);
}

function deckPanel(s: RaidState): UiNode {
  const fromDiscard = s.draw.length === 0;
  const pile = fromDiscard ? s.discard : s.draw;
  const groups = new Map<string, { c: CardInst; n: number }>();
  for (const uid of pile) {
    const c = cardOf(s, uid);
    const key = `${c.loot ? 'L' : 'T'}${c.id}${c.up ? '+' : ''}`;
    const g = groups.get(key);
    if (g === undefined) groups.set(key, { c, n: 1 });
    else g.n++;
  }
  const noiseOf = (c: CardInst): number => (c.loot ? lootDef(c.id).noise : statsOf(cardDef(c.id), c.up).noise);
  const list = [...groups.values()].sort((a, b) => noiseOf(b.c) - noiseOf(a.c) || (a.c.loot ? -1 : 1) - (b.c.loot ? -1 : 1));
  const cap = capNow(s);
  const lines: UiNode[] = list.slice(0, 14).map(({ c, n }) => {
    const noise = noiseOf(c);
    const busts = Math.max(0, s.turn.noise + noise) > cap;
    return row({ key: `${c.loot ? 'L' : 'T'}${c.id}${c.up ? '+' : ''}`, layout: { gap: 6, align: 'center' }, ...(c.loot ? {} : { tooltip: () => toolTip(c.id, c.up) }) }, [
      box({ layout: { width: 8, height: 8, shrink: 0 }, look: { fill: cardColor(c), radius: 4 } }),
      T(cardName(c), 14, busts ? C.red : c.loot ? cardColor(c) : C.ink, c.loot || busts ? 700 : 400, { wrap: false, layout: { grow: 1, shrink: 1 } }),
      T(t('噪{noise}', { noise }), 12, noise >= 3 ? C.red : noise <= 0 ? C.green : C.orange, 700, { wrap: false }),
      T(`×${n}`, 14, C.ink, 700, { wrap: false, layout: { width: 26 } }),
    ]);
  });
  if (list.length > 14) lines.push(T(t('……还有 {n} 种', { n: list.length - 14 }), 12, C.inkDim, 400, { key: 'more' }));
  const tot = deckTotals(s);
  return panel({ key: 'deck', id: 'hud-deck', layout: { inset: { right: 16, top: 138 }, width: 300, gap: 5 } }, [
    row({ layout: { align: 'center', gap: 8 } }, [T(fromDiscard ? t('牌库空了：翻牌会把弃牌洗回来') : t('牌库里还有'), 14, C.inkSoft), spacer(), T(t('{n} 张', { n: pile.length }), 18, C.ink, 700, { wrap: false })]),
    T(t('红字 = 现在翻到就爆'), 12, C.inkDim),
    hr(),
    ...lines,
    hr(),
    T(t('整副牌 {count} 张（赃物 {loot}）· 噪音合计 {noise}', { count: tot.count, loot: tot.loot, noise: tot.noise }), 12, C.inkSoft),
    T(t('洗匀后连翻 {n} 张的爆牌率 {rate}', { n: PREVIEW_FLIPS, rate: pct(deckBustRate(s, PREVIEW_FLIPS)) }), 12, C.inkSoft),
  ]);
}

function actionBar(h: HudHost, s: RaidState): UiNode {
  const escaping = s.phase === 'escape';
  const kids: UiNode[] = [];
  for (const id of ['peek', 'bury', 'muffle'] as const) {
    const g = gadgetMeta(id);
    kids.push(button(`btn-${id}`, `${g.name} ×${s.gadgets[id]}`, () => h.act('gadget', id), { disabled: !canUse(s, id), sub: `[${g.key}] ${g.hint}`, h: 54, w: 168, size: 16 }));
  }
  kids.push(box({ key: 'gap', layout: { width: 10 } }));
  const p = nextBustChance(s);
  kids.push(button('btn-flip', t('翻 牌'), () => h.act('flip'), { kind: 'primary', disabled: !canFlip(s), sub: t('[空格] 爆牌率 {rate}', { rate: pct(p) }), h: 64, w: 210, size: 24 }));
  kids.push(button('btn-bank', t('收 手'), () => h.act('bank'), { kind: 'good', disabled: !canBank(s) || s.row.length === 0, sub: t('[回车] 记下 +{gain}', { gain: s.turn.gain }), h: 64, w: 190, size: 22 }));
  if (escaping) {
    const last = s.row.length > 0 ? cardOf(s, s.row[s.row.length - 1]!) : null;
    const can = canDrop(s) && s.pending === null;
    kids.push(
      button('btn-drop', can && last !== null ? t('丢掉{name}', { name: t(lootDef(last.id).name) }) : t('割 肉'), () => h.act('drop'), {
        kind: 'danger',
        disabled: !can,
        sub: can && last !== null ? t('[D] 抹掉噪音，损失 {value}', { value: money(lootValue(last)) }) : t('[D] 刚翻出赃物时可丢'),
        h: 54,
        w: 210,
        size: 16,
      }),
    );
  } else {
    kids.push(button('btn-abort', t('放弃这间'), () => h.act('abort'), { kind: 'ghost', disabled: !canAbort(s) || s.cleared < 1, sub: t('直接奔逃'), h: 54, w: 130, size: 15, tip: t('两回合之间可以扔下这间房直接跑：这间的东西就没了') }));
  }
  return row({ key: 'actions', id: 'hud-actions', layout: { inset: { left: 0, right: 0, bottom: 18 }, justify: 'center', align: 'end', gap: 10 } }, kids);
}

/** 按钮上面那一行话：现在这一步最该知道的一件事 */
function coachLine(s: RaidState): UiNode {
  const room = s.room!;
  const escaping = s.phase === 'escape';
  const left = room.spec.clock - room.turns;
  const remaining = Math.max(0, room.spec.need - room.progress - s.turn.gain);
  const p = nextBustChance(s);
  let msg: string;
  let color: Rgba = C.inkSoft;
  const last = s.row.length > 0 ? cardOf(s, s.row[s.row.length - 1]!) : null;
  if (escaping && last !== null && last.loot && canDrop(s)) {
    msg = t('刚翻出【{name}】：留着它占 {noise} 点噪音；割肉 [D] 损失 {value}。还差 {remaining} 步。', {
      name: t(lootDef(last.id).name),
      noise: s.turn.rowNoise[s.turn.rowNoise.length - 1] ?? 0,
      value: money(lootValue(last)),
      remaining,
    });
    color = C.orange;
  } else if (s.row.length === 0) {
    msg =
      left > 1
        ? escaping
          ? t('还差 {remaining} 步，钟还剩 {left} 回合。翻牌开始这一回合。', { remaining, left })
          : t('还差 {remaining} 进度，钟还剩 {left} 回合。翻牌开始这一回合。', { remaining, left })
        : left === 1
          ? escaping
            ? t('还差 {remaining} 步，这是钟里的最后一回合：做不完就开始涨警戒。', { remaining })
            : t('还差 {remaining} 进度，这是钟里的最后一回合：做不完就开始涨警戒。', { remaining })
          : escaping
            ? t('已经超时：每多一回合警戒 +1。还差 {remaining} 步，尽快做完。', { remaining })
            : t('已经超时：每多一回合警戒 +1。还差 {remaining} 进度，尽快做完。', { remaining });
    if (left <= 1) color = C.orange;
  } else if (p <= 0) {
    msg = escaping ? t('下一张不会爆，白翻。再有 {remaining} 步这间就做完了。', { remaining }) : t('下一张不会爆，白翻。再有 {remaining} 进度这间就做完了。', { remaining });
    color = C.green;
  } else if (p >= 0.6) {
    msg = t('太悬了（{rate}）：收手记下 +{gain}，或者先用手法。', { rate: pct(p), gain: s.turn.gain });
    color = C.red;
  } else {
    msg = escaping
      ? t('爆了这回合的 +{gain} 就白干；不爆再有 {remaining} 步做完。翻，还是收？', { gain: s.turn.gain, remaining })
      : t('爆了这回合的 +{gain} 就白干；不爆再有 {remaining} 进度做完。翻，还是收？', { gain: s.turn.gain, remaining });
    color = p >= 0.3 ? C.orange : C.gold;
  }
  return row({ key: 'coach', id: 'hud-coach', layout: { inset: { left: 0, right: 0, bottom: 96 }, justify: 'center' } }, [box({ layout: { padding: [5, 16] }, look: { fill: [0.02, 0.03, 0.05, 0.78], radius: 9 } }, [T(msg, 15, color, 700, { wrap: false })])]);
}

function pendingModal(h: HudHost, s: RaidState): UiNode | null {
  const p = s.pending;
  if (p === null) return null;
  const kids: UiNode[] = [];
  if (p.t === 'bustDrop') {
    const c = cardOf(s, p.uid);
    kids.push(T(t('要爆了！'), 28, C.red, 700, { align: 'center' }));
    kids.push(T(t('翻出【{name}】，噪音 {noise} 超过上限 {cap}。', { name: t(lootDef(c.id).name), noise: s.turn.noise, cap: capNow(s) }), 16, C.ink, 400, { align: 'center' }));
    kids.push(T(t('丢掉它：噪音抹掉，接着跑。认栽：这回合的 {gain} 步白跑。', { gain: s.turn.gain }), 14, C.inkSoft, 400, { align: 'center' }));
    kids.push(
      row({ layout: { gap: 14, justify: 'center' } }, [
        button('btn-pending-drop', t('割肉：丢掉它（-{value}）', { value: money(lootValue(c)) }), () => h.act('pending', p.uid), { kind: 'danger', h: 54 }),
        button('btn-pending-keep', t('认栽：这回合白跑'), () => h.act('pending', -1), { h: 54 }),
      ]),
    );
  } else {
    kids.push(T(t('抛砖引玉'), 26, C.gold, 700, { align: 'center' }));
    kids.push(
      T(
        s.phase === 'escape'
          ? t('销毁一件这回合翻出的赃物：抹掉它的噪音，步数 +{bonus}。', { bonus: p.bonus })
          : t('销毁一件这回合翻出的赃物：抹掉它的噪音，进度 +{bonus}。', { bonus: p.bonus }),
        15,
        C.ink,
        400,
        { align: 'center' },
      ),
    );
    kids.push(
      row(
        { layout: { gap: 12, justify: 'center' } },
        p.options.map((uid, i) => {
          const c = cardOf(s, uid);
          return button(`btn-pending-${i}`, t('销毁{name}（-{value}）', { name: t(lootDef(c.id).name), value: money(lootValue(c)) }), () => h.act('pending', uid), { kind: 'danger', h: 52, key: `o${uid}` });
        }),
      ),
    );
    kids.push(row({ layout: { justify: 'center' } }, [button('btn-pending-keep', t('不销毁'), () => h.act('pending', -1), { h: 46 })]));
  }
  return box({ key: 'pending', id: 'modal-pending', layout: { inset: { left: 0, right: 0, top: 0, bottom: 0 }, align: 'center', justify: 'end', padding: [0, 0, 130, 0] }, look: { fill: [0.02, 0.03, 0.05, 0.45] } }, [panel({ layout: { padding: 22, gap: 12, width: 640 }, look: { border: { width: 2, color: p.t === 'bustDrop' ? C.red : C.gold } } }, kids)]);
}

// ───────────────────────── 选路 ─────────────────────────

function lootChips(ids: readonly string[]): UiNode {
  return row(
    { layout: { gap: 6 } },
    ids.map((id, i) => {
      const l = lootDef(id);
      return box({ key: `${id}${i}`, layout: { padding: [3, 8] }, look: { fill: C.buttonPress, radius: 6, border: { width: 1, color: LOOT_UI[id] ?? C.ink } }, tooltip: () => lootTip({ id, value: l.value }) }, [T(`${t(l.name)} ${money(l.value)}`, 12, LOOT_UI[id] ?? C.ink, 700, { wrap: false })]);
    }),
  );
}

function routeCard(h: HudHost, s: RaidState, spec: RoomSpec, i: number): UiNode {
  const tg = roomTag(spec.type);
  const body: UiNode[] = [];
  if (spec.rest) {
    body.push(T(t('不用干活。喘口气：警戒 −1。'), 15, C.green, 700));
    body.push(T(t('里面没有赃物，只有一次选牌。'), 14, C.inkSoft));
  } else {
    body.push(
      row({ layout: { gap: 14 } }, [stat(t('要做的进度'), `${spec.need}`, C.gold), stat(t('巡逻钟'), t('{n} 回合', { n: spec.clock }), C.cyan), stat(t('噪音上限'), `${spec.cap}`, spec.cap < s.tuning.cap ? C.red : C.ink)]),
    );
    if (spec.enterHeat > 0) body.push(T(t('进门就响：警戒 +{n}', { n: spec.enterHeat }), 14, C.red, 700));
    body.push(T(t('做完能拿：'), 13, C.inkSoft));
    body.push(lootChips(spec.loot));
  }
  body.push(T(t('三选一：{quality}', { quality: draftName(spec.draft) }), 13, C.inkSoft));
  body.push(spacer());
  body.push(button(`btn-route-${i}`, spec.rest ? t('钻进去') : t('进 去'), () => h.act('route', i), { kind: spec.rest ? 'good' : 'primary', w: '100%', h: 48 }));
  return col({ key: `route${i}`, layout: { width: 300, height: 318, padding: 0, gap: 0 }, look: { fill: C.panelSolid, radius: 14, border: { width: 2, color: tg.color }, shadow: { blur: 18, y: 6, color: [0, 0, 0, 0.5] } } }, [
    box({ layout: { height: 8 }, look: { fill: tg.color, radius: 4 } }),
    col({ layout: { padding: [10, 16, 14, 16], gap: 8, grow: 1 } }, [row({ layout: { gap: 8, align: 'center' } }, [T(t(spec.name), 21, C.ink, 700, { wrap: false }), spacer(), tag(tg.name, tg.color, 13)]), ...body]),
  ]);
}

/** 包里的东西 + 保险箱（选路和分赃时都能改） */
function safePanel(h: HudHost, s: RaidState, width: number): UiNode {
  const items = s.cards.filter((c) => !c.gone && c.origin !== 'crew');
  const used = insuredCount(s);
  const chips: UiNode[] = items.map((c) => {
    const can = canInsure(s, c.uid);
    const color = cardColor(c);
    const what = c.loot ? money(lootValue(c)) : c.origin === 'gear' ? t('装备牌') : t('新牌');
    return row(
      {
        key: `c${c.uid}`,
        id: `insure-${c.uid}`,
        layout: { gap: 6, align: 'center', padding: [5, 9] },
        look: { fill: c.insured ? [0.02, 0.12, 0.16, 1] : C.buttonPress, radius: 8, border: { width: c.insured ? 2 : 1, color: c.insured ? C.cyan : C.edge }, opacity: can ? 1 : 0.55 },
        states: { hover: { fill: C.buttonHover } },
        ...(can ? { onTap: () => h.act('insure', c.uid) } : {}),
      },
      [box({ layout: { width: 8, height: 8, shrink: 0 }, look: { fill: color, radius: 4 } }), T(cardName(c), 13, c.loot ? color : C.ink, 700, { wrap: false }), T(what, 12, C.inkSoft, 400, { wrap: false }), spacer(), T(c.insured ? t('已锁') : '', 12, C.cyan, 700, { wrap: false })],
    );
  });
  return panel({ key: 'safe', id: 'panel-safe', layout: { width, gap: 6 } }, [
    row({ layout: { align: 'center', gap: 8 } }, [T(t('保险箱'), 16, C.cyan, 700), T(t('{used} / {total} 格', { used, total: s.safeSlots }), 14, C.inkSoft), spacer(), T(t('点一下锁进去：被抓也带得走'), 12, C.inkDim)]),
    ...(chips.length > 0 ? chips : [T(t('包里还没有东西。班底的牌丢不了，不用锁。'), 13, C.inkDim)]),
  ]);
}

function deckSummary(s: RaidState, extra: readonly string[] = []): UiNode {
  const tot = deckTotals(s);
  const rate = deckBustRate(s, PREVIEW_FLIPS, extra);
  return row({ key: 'decksum', id: 'deck-summary', layout: { gap: 22, align: 'end' } }, [
    stat(t('整副牌'), t('{n} 张', { n: tot.count })),
    stat(t('其中赃物'), t('{n} 件', { n: tot.loot }), tot.loot > 0 ? C.red : C.ink),
    stat(t('牌面进度合计'), `${tot.progress}`, C.gold),
    stat(t('噪音合计'), `${tot.noise}`, C.orange),
    stat(t('连翻 {n} 张的爆牌率', { n: PREVIEW_FLIPS }), pct(rate), riskColor(rate), 24),
  ]);
}

function routeScreen(h: HudHost, s: RaidState): UiNode {
  const can = canExtract(s);
  const last = s.routes.length === 0;
  const esc = escapeSpec(s.cleared, s.tuning);
  const bag = bagLoot(s);
  const noise = bag.reduce((a, c) => a + lootDef(c.id).noise, 0);
  const extract = panel({ key: 'extract', layout: { width: 300, height: 318, gap: 8 }, look: { border: { width: 2, color: C.orange } } }, [
    row({ layout: { gap: 8, align: 'center' } }, [T(t('呼叫撤离'), 21, C.orange, 700), spacer(), tag(t('奔逃'), C.orange, 13)]),
    row({ layout: { gap: 14 } }, [stat(t('要跑的步数'), `${esc.need}`, C.orange), stat(t('限时'), t('{n} 回合', { n: esc.clock }), C.cyan)]),
    T(t('每张工具牌 1 步；赃物只出声、不走路。刚翻出的赃物可以当场丢掉。'), 13, C.inkSoft),
    T(t('现在背着 {count} 件赃物，噪音合计 {noise}。', { count: bag.length, noise }), 14, bag.length > 0 ? C.ink : C.inkDim, 700),
    T(can ? t('带出去值 {value}', { value: money(bagValue(s) + s.pocket) }) : t('至少做完一间房才能撤'), 14, can ? C.gold : C.inkDim, 700),
    spacer(),
    button('btn-extract', t('撤！'), () => h.act('extract'), { kind: 'danger', disabled: !can, w: '100%', h: 48 }),
  ]);
  return col({ key: 'route', id: 'screen-route', layout: { inset: { left: 0, right: 0, top: 0, bottom: 0 }, align: 'center', justify: 'center', gap: 16 }, look: { fill: C.shade } }, [
    T(last ? t('已经到底了：只能撤') : s.cleared === 0 ? t('第 1 层：从哪进？') : t('第 {tier} 层：接着往里走，还是见好就收？', { tier: s.tier + 1 }), 30, C.ink, 700),
    row({ layout: { gap: 16, align: 'start' } }, [...s.routes.map((r, i) => routeCard(h, s, r, i)), extract]),
    panel({ layout: { padding: [12, 20] } }, [deckSummary(s)]),
    ...(s.cleared > 0 ? [safePanel(h, s, 620)] : []),
  ]);
}

// ───────────────────────── 分赃 ─────────────────────────

function lootScreen(h: HudHost, s: RaidState): UiNode {
  const o = s.offer!;
  const lootKids: UiNode[] = o.items.map((it, i) => {
    const l = lootDef(it.id);
    const footer: UiNode[] = [];
    if (it.state === 'pending') {
      const pv = previewTake(s, it.id, PREVIEW_FLIPS);
      footer.push(
        row({ layout: { gap: 6, align: 'center' } }, [T(t('连翻 {n} 张爆牌率', { n: PREVIEW_FLIPS }), 12, C.inkSoft), spacer(), T(pct(pv.before), 14, riskColor(pv.before), 700), T('→', 14, C.inkSoft), T(pct(pv.after), 16, riskColor(pv.after), 700, { id: `loot-after-${i}` })]),
      );
      footer.push(
        row({ layout: { gap: 8 } }, [
          button(`btn-take-${i}`, t('拿 走'), () => h.act('take', i), { kind: 'primary', h: 40, grow: 1, size: 16 }),
          button(`btn-skip-${i}`, t('不要'), () => h.act('skip', i), { h: 40, size: 15 }),
        ]),
      );
    } else footer.push(T(it.state === 'taken' ? t('已装包：洗进牌库了') : t('留下了'), 14, it.state === 'taken' ? C.gold : C.inkDim, 700));
    return lootCard(it.id, l.value, { key: `loot${i}`, footer, dim: it.state === 'skipped' });
  });
  const draftKids: UiNode[] = o.draft.map((id, i) => toolCard(id, false, { key: `draft${i}`, w: 300, tapId: `btn-draft-${i}`, ...(o.drafted ? { dim: true } : { onTap: () => h.act('draft', i) }) }));
  const pendingLeft = o.items.filter((it) => it.state === 'pending').length;
  const W = 1010;
  return col({ key: 'loot', id: 'screen-loot', layout: { inset: { left: 0, right: 0, top: 0, bottom: 0 }, align: 'center', justify: 'center', gap: 12 }, look: { fill: C.shade } }, [
    T(o.items.length > 0 ? t('得手：{room}', { room: t(o.from) }) : t('{room}：喘口气', { room: t(o.from) }), 30, C.gold, 700),
    ...(o.items.length > 0
      ? [
          panel({ layout: { gap: 10, padding: 16, width: W } }, [
            row({ layout: { gap: 10, align: 'center' } }, [T(t('赃物'), 18, C.ink, 700), T(t('拿了就洗进牌库：翻到它只出声、不干活'), 13, C.inkSoft)]),
            row({ layout: { gap: 12, justify: 'center' } }, lootKids),
          ]),
        ]
      : []),
    panel({ layout: { gap: 10, padding: 16, width: W } }, [
      row({ layout: { gap: 10, align: 'center' } }, [T(t('三选一'), 18, C.ink, 700), T(o.drafted ? t('选好了') : t('点一张带走（也可以都不要）。撤出去就归你'), 13, o.drafted ? C.gold : C.inkSoft)]),
      row({ layout: { gap: 12, justify: 'center' } }, draftKids),
    ]),
    row({ layout: { gap: 14, align: 'end', width: W } }, [
      safePanel(h, s, 380),
      panel({ layout: { gap: 10, padding: [12, 20], grow: 1 } }, [
        deckSummary(s),
        row({ layout: { justify: 'end' } }, [button('btn-proceed', pendingLeft > 0 ? t('剩下 {n} 件不要了，走', { n: pendingLeft }) : t('走，看下一步'), () => h.act('proceed'), { kind: 'primary', h: 48, w: 300 })]),
      ]),
    ]),
  ]);
}

// ───────────────────────── 结算 ─────────────────────────

function debriefScreen(h: HudHost): UiNode {
  const st = h.settlement!;
  const out = st.outcome === 'extracted';
  const lines: UiNode[] = st.loot.map((l, i) =>
    row({ key: `l${i}`, layout: { gap: 10, align: 'center' } }, [
      T(l.broken ? t('{name}（碎）', { name: t(l.name) }) : t(l.name), 15, l.kept ? C.ink : C.inkDim, 400, { wrap: false, layout: { grow: 1 } }),
      ...(l.insured ? [tag(t('保险箱'), C.cyan)] : []),
      T(l.kept ? `+${money(l.value)}` : t('没收 {value}', { value: money(l.value) }), 15, l.kept ? C.gold : C.red, 700, { wrap: false }),
    ]),
  );
  const names = (ids: readonly string[]): string => ids.map((id) => t(cardDef(id).name)).join(t('、'));
  return col({ key: 'debrief', id: 'screen-debrief', layout: { inset: { left: 0, right: 0, top: 0, bottom: 0 }, align: 'center', justify: 'center' }, look: { fill: C.shade } }, [
    panel({ layout: { width: 620, padding: 26, gap: 10 }, look: { border: { width: 2, color: out ? C.gold : C.red } } }, [
      T(out ? t('撤出来了！') : t('被抓了'), 38, out ? C.gold : C.red, 700, { align: 'center' }),
      T(out ? t('做完 {n} 间房，全身而退。', { n: st.cleared }) : t('做到第 {n} 间，警报拉满。没上保险的全部没收。', { n: st.cleared }), 15, C.inkSoft, 400, { align: 'center' }),
      hr(),
      ...(lines.length > 0 ? lines : [T(t('这一趟没带出赃物。'), 14, C.inkDim)]),
      ...(st.pocket > 0 ? [row({ layout: { gap: 10 } }, [T(t('顺手摸的现金'), 15, C.ink, 400, { layout: { grow: 1 } }), T(`+${money(st.pocket)}`, 15, C.green, 700)])] : []),
      ...(st.depthBonus > 0 ? [row({ layout: { gap: 10 } }, [T(t('深入奖金'), 15, C.ink, 400, { layout: { grow: 1 } }), T(`+${money(st.depthBonus)}`, 15, C.green, 700)])] : []),
      hr(),
      row({ layout: { gap: 10, align: 'center' } }, [T(t('到手'), 18, C.ink, 700, { layout: { grow: 1 } }), T(money(st.cash), 30, C.gold, 700, { id: 'debrief-cash' })]),
      ...(st.cardsKept.length > 0 ? [T(t('新牌入库：{names}', { names: names(st.cardsKept) }), 14, C.green, 700)] : []),
      ...(st.cardsLost.length > 0 ? [T(t('没带出来的新牌：{names}', { names: names(st.cardsLost) }), 14, C.inkDim)] : []),
      ...(st.gearLost.length > 0 ? [T(t('装备牌被没收：{names}', { names: names(st.gearLost) }), 14, C.red, 700)] : []),
      row({ layout: { justify: 'center', padding: [8, 0, 0, 0] } }, [button('btn-home', t('回据点'), () => h.act('home'), { kind: 'primary', w: 240, h: 50 })]),
    ]),
  ]);
}

// ───────────────────────── 据点 ─────────────────────────

function rulesList(): readonly string[] {
  return [
    t('每回合从牌库顶一张一张翻。每张牌加噪音、加进度。'),
    t('随时可以【收手】记下这回合的进度；噪音超过上限 = 爆牌，这回合白干。'),
    t('每间房有巡逻钟：钟走完还没做完，每回合警戒 +1。警戒 5 格 = 被抓。'),
    t('赃物拿了就洗进牌库：翻到它只出声、不干活。越贪，牌越吵。'),
    t('第 4 张起手热 +1、第 6 张起 +2：翻得越深越赚，也越容易爆。'),
    t('撤离要奔逃：赃物越多越难跑，可以当场割肉。'),
    t('被抓：没上保险的赃物、新牌、带来的装备牌全部没收。'),
  ];
}

function hideoutScreen(h: HudHost): UiNode {
  const m = h.meta;
  const crew = new Map<string, number>();
  for (const id of CREW_DECK) crew.set(id, (crew.get(id) ?? 0) + 1);
  const crewChips: UiNode[] = [...crew.entries()].map(([id, n]) => {
    const d = cardDef(id);
    return row({ key: id, layout: { gap: 6, align: 'center', padding: [4, 9] }, look: { fill: C.buttonPress, radius: 8, border: { width: 1, color: KIND_UI[d.kind] } }, tooltip: () => toolTip(id, false) }, [T(`${t(d.name)} ×${n}`, 13, C.ink, 700, { wrap: false })]);
  });
  const stashKids: UiNode[] = m.stash.map((c) => {
    const on = m.loadout.includes(c.uid);
    const full = m.loadout.length >= m.gearSlots;
    return toolCard(c.id, c.up, {
      key: `s${c.uid}`,
      w: 208,
      picked: on,
      footer: [
        row({ layout: { gap: 6 } }, [
          button(`btn-loadout-${c.uid}`, on ? t('卸下') : t('带上'), () => h.act('loadout', c.uid), { kind: on ? 'plain' : 'good', disabled: !on && full, h: 34, size: isSourceLanguage() ? 14 : 13, ...(isSourceLanguage() ? {} : { padX: 8 }), grow: 1 }),
          button(`btn-upgrade-${c.uid}`, c.up ? t('已强化') : t('强化 {price}', { price: money(PRICES.upgrade) }), () => h.act('upgrade', c.uid), { disabled: c.up || m.cash < PRICES.upgrade, h: 34, size: 13, ...(isSourceLanguage() ? {} : { padX: 10 }) }),
        ]),
      ],
    });
  });
  const marketKids: UiNode[] = m.market.map((it, i) =>
    toolCard(it.id, false, { key: `m${i}`, w: 208, dim: it.sold, footer: [button(`btn-buy-${i}`, it.sold ? t('卖掉了') : t('买 {price}', { price: money(it.price) }), () => h.act('buy', i), { kind: 'primary', disabled: it.sold || m.cash < it.price, h: 34, size: 14, w: '100%' })] }),
  );
  const safe = safeSlotPrice(m);
  const gear = gearSlotPrice(m);
  const upgrade = (id: string, label: string, sub: string, price: number | null, act: () => void): UiNode =>
    row({ key: id, layout: { gap: 10, align: 'center' } }, [
      col({ layout: { gap: 0, grow: 1 } }, [T(label, 15, C.ink, 700), T(sub, 12, C.inkSoft)]),
      button(`btn-${id}`, price === null ? t('到顶了') : money(price), act, { disabled: price === null || m.cash < price, h: 36, size: 14, w: 104 }),
    ]);
  return row({ key: 'hideout', id: 'screen-hideout', layout: { inset: { left: 0, right: 0, top: 0, bottom: 0 }, padding: 22, gap: 18 }, look: { fill: [0.012, 0.016, 0.024, 0.9] } }, [
    col({ layout: { width: 380, gap: 14, shrink: 0 } }, [
      col({ layout: { gap: 2 } }, [T(t('金砖卡手'), 46, C.gold, 700), T(t('GREED DECK · 翻牌搏命的摸金卡牌'), 14, C.inkSoft)]),
      panel({ layout: { gap: 10 } }, [
        row({ layout: { gap: 22, align: 'end' } }, [stat(t('现金'), money(m.cash), C.gold, 30), stat(t('已出动'), t('{n} 趟', { n: m.stats.raids })), stat(t('撤出 / 被抓'), `${m.stats.extracted} / ${m.stats.caught}`)]),
        row({ layout: { gap: 22 } }, [stat(t('单趟最高'), money(m.stats.bestHaul), C.ink, 16), stat(t('累计到手'), money(m.stats.totalCash), C.ink, 16)]),
      ]),
      panel({ layout: { gap: 6, grow: 1 } }, [T(t('规矩'), 17, C.ink, 700), ...rulesList().map((r, i) => row({ key: `r${i}`, layout: { gap: 8, align: 'start' } }, [T(`${i + 1}`, 13, C.gold, 700, { layout: { width: 14, shrink: 0 } }), T(r, 13, C.inkSoft, 400, { layout: { grow: 1 } })]))]),
      button('btn-start', t('出发：第 {n} 趟', { n: m.raidNum }), () => h.act('start'), { kind: 'primary', h: 66, size: 26, sub: t('[回车]　　[M] 静音') }),
    ]),
    col({ layout: { grow: 1, gap: 14 } }, [
      panel({ layout: { gap: 8 } }, [
        row({ layout: { gap: 10, align: 'center' } }, [T(t('班底'), 17, C.ink, 700), T(t('每一趟都带的 10 张，丢不了'), 13, C.inkSoft)]),
        row({ layout: { gap: 8 } }, crewChips),
      ]),
      panel({ layout: { gap: 8 } }, [
        row({ layout: { gap: 10, align: 'center' } }, [T(t('装备牌'), 17, C.ink, 700), T(t('出战 {used} / {total} 张 · 带进去的被抓就没收', { used: m.loadout.length, total: m.gearSlots }), 13, C.inkSoft), spacer(), T(t('仓库 {n} 张', { n: m.stash.length }), 13, C.inkDim)]),
        stashKids.length > 0 ? scroll({ id: 'stash-scroll', axis: 'x', layout: { dir: 'row', gap: 10 } }, stashKids) : T(t('仓库是空的。去黑市买，或者带新牌撤出来。'), 14, C.inkDim),
        ...(stashKids.length > 5 ? [T(t('牌多了可以左右拖 / 滚轮翻'), 12, C.inkDim)] : []),
      ]),
      panel({ layout: { gap: 8 } }, [
        row({ layout: { gap: 10, align: 'center' } }, [T(t('黑市'), 17, C.ink, 700), T(t('每趟回来换一批货'), 13, C.inkSoft), spacer(), button('btn-reroll', t('换一批 {price}', { price: money(PRICES.reroll) }), () => h.act('reroll'), { disabled: m.cash < PRICES.reroll, h: 34, size: 14 })]),
        row({ layout: { gap: 10 } }, marketKids),
      ]),
      panel({ layout: { gap: 8 } }, [
        row({ layout: { gap: 10, align: 'center' } }, [T(t('门路'), 17, C.ink, 700), T(t('只给你更多选择，不替你担风险'), 13, C.inkSoft)]),
        row({ layout: { gap: 26 } }, [
          col({ layout: { gap: 8, grow: 1 } }, [
            upgrade('buysafe', t('保险箱 {used} / {total} 格', { used: m.safeSlots, total: META_LIMITS.safeSlots }), t('多锁一样东西：被抓也带得走'), safe, () => h.act('buySafe')),
            upgrade('buygear', t('装备栏 {used} / {total} 张', { used: m.gearSlots, total: META_LIMITS.gearSlots }), t('多带一张装备牌出战'), gear, () => h.act('buyGear')),
          ]),
          col(
            { layout: { gap: 8, grow: 1 } },
            (['peek', 'bury', 'muffle'] as const).map((id) => {
              const g = gadgetMeta(id);
              return upgrade(`buygadget-${id}`, t('{name} ×{count}（每趟）', { name: g.name, count: m.gadgets[id] }), g.hint, gadgetPrice(m, id), () => h.act('buyGadget', id));
            }),
          ),
        ]),
      ]),
    ]),
  ]);
}

// ───────────────────────── 整棵树 ─────────────────────────

export function buildHud(h: HudHost): UiNode {
  const kids: UiNode[] = [];
  const s = h.raid;
  if (h.screen === 'hideout') kids.push(hideoutScreen(h));
  else if (s !== null) {
    kids.push(topBar(h, s));
    if (s.phase === 'room' || s.phase === 'escape') {
      kids.push(turnPanel(h, s));
      kids.push(deckPanel(s));
      kids.push(actionBar(h, s));
      if (s.pending === null) kids.push(coachLine(s));
      const modal = pendingModal(h, s);
      if (modal !== null) kids.push(modal);
    } else if (s.phase === 'route') kids.push(routeScreen(h, s));
    else if (s.phase === 'loot') kids.push(lootScreen(h, s));
    if (h.screen === 'debrief' && h.settlement !== null) kids.push(debriefScreen(h));
  }
  // 盖着面板的时候（选路、分赃、结算、据点）提示放到最下面，不压标题
  const overlay = h.screen !== 'raid' || (s !== null && s.phase !== 'room' && s.phase !== 'escape');
  if (h.toast !== null) {
    kids.push(
      row({ key: 'toast', id: 'toast', layout: { inset: overlay ? { left: 0, right: 0, bottom: 34 } : { left: 0, right: 0, top: 146 }, justify: 'center' }, transition: { opacity: 0.18, offset: 0.18 } }, [
        box({ layout: { padding: [10, 26] }, look: { fill: [0.02, 0.03, 0.05, 0.92], radius: 12, border: { width: 2, color: h.toast.color }, shadow: { blur: 20, y: 6, color: [0, 0, 0, 0.6] } } }, [T(h.toast.text, 24, h.toast.color, 700, { wrap: false })]),
      ]),
    );
  }
  return box({ key: 'root', layout: { width: '100%', height: '100%' } }, kids);
}

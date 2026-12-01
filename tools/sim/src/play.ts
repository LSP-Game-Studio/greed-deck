// 批量跑：同一个机器人打 N 趟，出一行统计；另有"旗鼓相当的决定"的计数（验收 D）。
import { TUNING, bagLoot, cardDef, createRaid, lootValue } from '@greed/kernel';
import type { GadgetCharges, RaidState, Tuning } from '@greed/kernel';
import { finishRaid } from './bot';
import type { Bot } from './bot';

export interface SimSetup {
  /** 带进去的装备牌（牌 id） */
  gear?: readonly string[];
  gadgets?: GadgetCharges;
  safeSlots?: number;
  tuning?: Tuning;
}

export interface RaidResult {
  extracted: boolean;
  /** 到手的现金：带出来的（或上了保险的）战利品 + 深度奖金 */
  cash: number;
  /** 净值：现金 − 被没收的装备牌的黑市价 + 新入库的牌折半 */
  net: number;
  cleared: number;
  busts: number;
  turns: number;
  flips: number;
  heat: number;
  lootTaken: number;
  heatBust: number;
  heatOvertime: number;
  heatEscape: number;
}

/** 一趟打完之后值多少（和 meta.ts 的 settleRaid 同一套口径，不碰仓库） */
export function resultOf(s: RaidState): RaidResult {
  const extracted = s.outcome === 'extracted';
  let cash = 0;
  let net = 0;
  let lootTaken = 0;
  for (const c of s.cards) {
    if (c.loot) lootTaken++;
    if (c.gone) continue;
    const kept = extracted || c.insured;
    if (c.loot) {
      if (kept) cash += lootValue(c);
    } else if (c.origin === 'draft') {
      if (kept) net += cardDef(c.id).price * 0.5;
    } else if (c.origin === 'gear' && !kept) net -= cardDef(c.id).price;
  }
  if (extracted) cash += s.tuning.depthBonus * s.cleared + s.pocket;
  net += cash;
  return { extracted, cash, net, cleared: s.cleared, busts: s.stats.busts, turns: s.stats.turns, flips: s.stats.flips, heat: s.heat, lootTaken, heatBust: s.stats.busts, heatOvertime: s.stats.heatOvertime, heatEscape: s.stats.heatEscape };
}

export function newRaid(seed: number, setup: SimSetup = {}): RaidState {
  return createRaid({
    seed,
    gear: (setup.gear ?? ['hydraulic']).map((id, i) => ({ id, up: false, stashUid: i + 1 })),
    ...(setup.gadgets !== undefined ? { gadgets: setup.gadgets } : {}),
    ...(setup.safeSlots !== undefined ? { safeSlots: setup.safeSlots } : {}),
    tuning: setup.tuning ?? TUNING,
  });
}

export interface Summary {
  name: string;
  n: number;
  extractRate: number;
  /** 被抓的比例 */
  captureRate: number;
  evCash: number;
  evNet: number;
  cashIfOut: number;
  cleared: number;
  busts: number;
  turns: number;
  flips: number;
  lootTaken: number;
  /** 每趟平均爆几次牌（heatBust）、超时吃几格警戒；其中奔逃时吃的 */
  heatBust: number;
  heatOvertime: number;
  heatEscape: number;
}

export function simulate(bot: Bot, n: number, setup: SimSetup = {}, seed0 = 1): Summary {
  let out = 0;
  let cash = 0;
  let net = 0;
  let cashOut = 0;
  let cleared = 0;
  let busts = 0;
  let turns = 0;
  let flips = 0;
  let lootTaken = 0;
  let heatBust = 0;
  let heatOvertime = 0;
  let heatEscape = 0;
  for (let i = 0; i < n; i++) {
    const s = newRaid(seed0 + i * 7919, setup);
    finishRaid(s, bot);
    const r = resultOf(s);
    if (r.extracted) {
      out++;
      cashOut += r.cash;
    }
    cash += r.cash;
    net += r.net;
    cleared += r.cleared;
    busts += r.busts;
    turns += r.turns;
    flips += r.flips;
    lootTaken += r.lootTaken;
    heatBust += r.heatBust;
    heatOvertime += r.heatOvertime;
    heatEscape += r.heatEscape;
  }
  return {
    name: bot.name,
    n,
    extractRate: out / n,
    captureRate: 1 - out / n,
    evCash: cash / n,
    evNet: net / n,
    cashIfOut: out > 0 ? cashOut / out : 0,
    cleared: cleared / n,
    busts: busts / n,
    turns: turns / n,
    flips: flips / n,
    lootTaken: lootTaken / n,
    heatBust: heatBust / n,
    heatOvertime: heatOvertime / n,
    heatEscape: heatEscape / n,
  };
}

export interface DecisionCount {
  /** 每趟平均有几个大决定（拿不拿、撤不撤） */
  decisions: number;
  /** 其中两个选项的期望净值差在 margin 以内的 */
  close: number;
  raids: number;
}

/**
 * 数"旗鼓相当的决定"：每到一个大决定，把两个选项各自往后推演 rollouts 趟（同一个机器人接着打），
 * 比期望净值。差得不到 margin（相对较大的那个；两边都很小时按 floor 算）就算旗鼓相当
 */
export function countCloseDecisions(bot: Bot, raids: number, setup: SimSetup = {}, rollouts = 80, margin = 0.15, floor = 400, seed0 = 99): DecisionCount {
  let decisions = 0;
  let close = 0;
  for (let i = 0; i < raids; i++) {
    const s = newRaid(seed0 + i * 104729, setup);
    finishRaid(s, bot, {
      onDecision(_kind, state, options) {
        const ev = options.map((apply, oi) => {
          let total = 0;
          for (let k = 0; k < rollouts; k++) {
            const c = structuredClone(state);
            c.rng.s = (seed0 * 31 + i * 977 + k * 7919 + oi * 13 + decisions * 101) >>> 0;
            apply(c);
            finishRaid(c, bot);
            total += resultOf(c).net;
          }
          return total / rollouts;
        });
        decisions++;
        const a = ev[0]!;
        const b = ev[1]!;
        if (Math.abs(a - b) <= margin * Math.max(Math.abs(a), Math.abs(b), floor)) close++;
      },
    });
  }
  return { decisions: decisions / raids, close: close / raids, raids };
}

/** 包里现在有几件、值多少（表里用） */
export function bagSummary(s: RaidState): { count: number; value: number } {
  const bag = bagLoot(s);
  return { count: bag.length, value: bag.reduce((a, c) => a + lootValue(c), 0) };
}

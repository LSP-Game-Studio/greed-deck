// 模拟用的机器人：按一套可调的性格把一趟从头打到尾。用来出验收表（docs/设计.md）。
//
// 翻不翻（按"赶不赶得上巡逻钟"想）：
//   这副牌一回合大概能做多少进度 Y = 噪音预算能翻的张数 × 每张平均进度；
//   现在收手 → 还差 R′，剩 T 个不超时的回合 → 预计超时 max(0, R′/Y − T) 回合，每回合一格警戒；
//   再翻一张 → p 的概率爆牌（丢掉这回合攒的、再加一格警戒），1−p 的概率多赚平均 a 点。
//   两边都折成"预计多吃几格警戒"比大小；警戒快到顶时再多吃的每一格按"要被抓了"加重。
// 奔逃时翻出战利品：留着它占掉的噪音预算折成警戒，再按"包里的东西有多大可能全丢"折成钱，和它的售价比——不值就丢。
// 性格只有几个数：多怕爆牌、多重的包敢背、警戒到几就撤。
import {
  LOOT,
  bank,
  canExtract,
  canUse,
  capNow,
  cardDef,
  cardOf,
  chooseRoute,
  draftCard,
  dropLast,
  extract,
  flip,
  instStats,
  lootDef,
  lootValue,
  bagValue,
  streakBonus,
  proceed,
  resolvePending,
  skipLoot,
  takeLoot,
  toggleInsure,
  useGadget,
} from '@greed/kernel';
import type { CardInst, RaidState, RoomSpec } from '@greed/kernel';

const DEBUG = typeof process !== 'undefined' && process.env.BOT_DEBUG === '1';

export interface Bot {
  name: string;
  /** 爆牌那一边的代价乘几：> 1 更怕爆，< 1 更敢翻 */
  bustFear: number;
  /** 警戒会顶到"再一格就被抓"时，每多一格加重几倍 */
  capturePanic: number;
  /** 拿不拿这一件 */
  take(s: RaidState, lootId: string): boolean;
  /** 选路；返回 'extract' = 叫撤离 */
  route(s: RaidState): number | 'extract';
  /** 三选一里各张牌的分数（越高越想要）；都不到 0 就不拿 */
  draftScore(s: RaidState, cardId: string): number;
  /** 把一格警戒折成钱：包里的东西 × 这个系数（下标 = 现在的警戒），至少 heatFloor */
  heatPrice: readonly number[];
  heatFloor: number;
  /** 看情况：留几格警戒的余量 */
  leaveAt: number;
  useGadgets: boolean;
}

/** 这张牌现在翻出来大概加多少进度（照 raid.ts 的结算估，不改状态） */
export function estimateGain(s: RaidState, c: CardInst): number {
  if (c.loot) return 0;
  const st = instStats(c);
  const position = s.row.length + 1;
  const hot = streakBonus(position, s.tuning);
  if (s.phase === 'escape') return 1 + st.dist + hot;
  const t = s.turn;
  const prev = s.row.length > 0 ? cardOf(s, s.row[s.row.length - 1]!) : null;
  const noise = Math.max(0, t.noise + st.noise);
  let g = st.progress + hot;
  for (const f of st.fx) {
    if (f.t === 'chain') {
      for (const r of s.row) {
        const rc = cardOf(s, r);
        if (!rc.loot && cardDef(rc.id).kind === f.kind) g += f.per;
      }
    } else if (f.t === 'afterKind') {
      if (prev !== null && !prev.loot && cardDef(prev.id).kind === f.kind) g += f.bonus;
    } else if (f.t === 'nth') {
      if (position >= f.n) g += f.bonus;
    } else if (f.t === 'noiseScale') g += Math.floor(noise * f.mul);
    else if (f.t === 'perLoot') g += t.lootFlipped * f.bonus;
    else if (f.t === 'quiet') {
      if (noise <= f.max) g += f.bonus;
    }
  }
  return g;
}

function wouldBust(s: RaidState, c: CardInst): boolean {
  const cap = capNow(s);
  const t = s.turn;
  if (c.loot) return t.noise + (t.silenceNextLoot ? 0 : lootDef(c.id).noise) > cap;
  const st = instStats(c);
  let add = 0;
  for (const f of st.fx) if (f.t === 'cap') add += f.add;
  return Math.max(0, t.noise + st.noise) > cap + add;
}

/** 翻下一张：[爆的概率, 不爆时平均多赚多少] */
function flipOutlook(s: RaidState): [number, number] {
  const pile = s.draw.length > 0 ? s.draw : s.discard;
  if (pile.length === 0) return [0, 0];
  if (s.draw.length > 0 && s.revealed > 0) {
    const c = cardOf(s, s.draw[s.draw.length - 1]!);
    return wouldBust(s, c) ? [1, 0] : [0, estimateGain(s, c)];
  }
  let busts = 0;
  let gain = 0;
  for (const uid of pile) {
    const c = cardOf(s, uid);
    if (wouldBust(s, c)) busts++;
    else gain += estimateGain(s, c);
  }
  const safe = pile.length - busts;
  return [busts / pile.length, safe > 0 ? gain / safe : 0];
}

export interface DeckShape {
  count: number;
  /** 整副牌的净噪音 */
  noise: number;
  /** 一回合大概能做多少（进度；escape = true 时是步数） */
  perTurn: number;
}

/** 这副牌的"体型"：多少张、多吵、一回合大概能做多少 */
export function deckShape(s: RaidState, cap: number, escape: boolean): DeckShape {
  let count = 0;
  let noise = 0;
  let gain = 0;
  for (const c of s.cards) {
    if (c.gone || s.exhausted.includes(c.uid)) continue;
    count++;
    if (c.loot) {
      noise += lootDef(c.id).noise;
      continue;
    }
    const st = instStats(c);
    noise += st.noise;
    if (escape) gain += 1 + st.dist;
    else {
      gain += st.progress;
      // 连携的加成粗估成一半
      for (const f of st.fx) {
        if (f.t === 'chain') gain += f.per;
        else if (f.t === 'afterKind' || f.t === 'nth' || f.t === 'quiet') gain += f.bonus * 0.5;
        else if (f.t === 'noiseScale') gain += 3 * f.mul;
        else if (f.t === 'cap') noise -= f.add * 0.7;
      }
    }
  }
  if (count === 0) return { count: 0, noise: 0, perTurn: 0 };
  const avgNoise = Math.max(0.35, noise / count);
  const flips = Math.min(count, (cap - 0.5) / avgNoise);
  return { count, noise, perTurn: Math.max(0.5, (gain / count) * flips * 0.85) };
}

/** 多吃 x 格警戒有多疼：顶到"再一格就被抓"之后每格加重 */
function pain(s: RaidState, bot: Bot, x: number): number {
  const room = s.tuning.maxHeat - 1 - s.heat;
  return x + bot.capturePanic * Math.max(0, x - room);
}

/** 一格警戒折多少钱：包里的东西越多、警戒越高越贵 */
function heatDollars(s: RaidState, bot: Bot): number {
  const price = bot.heatPrice[Math.min(s.heat, bot.heatPrice.length - 1)] ?? 1;
  return Math.max(bot.heatFloor, (bagValue(s) + s.pocket) * price);
}

interface Pile {
  count: number;
  noise: number;
  gain: number;
  /** 其中工具牌几张（手热只加在工具牌上） */
  tools: number;
}

/** 一回合翻 n 张，手热一共多给多少（每张都是工具牌的话） */
function hotSum(n: number): number {
  return Math.max(0, n - 3) + Math.max(0, n - 5);
}

/** 一摞牌加起来：几张、多吵、能做多少（连携的加成粗估一半） */
function pileOf(s: RaidState, uids: readonly number[], escape: boolean): Pile {
  let noise = 0;
  let gain = 0;
  let tools = 0;
  for (const uid of uids) {
    const c = cardOf(s, uid);
    if (c.loot) {
      noise += lootDef(c.id).noise;
      continue;
    }
    tools++;
    const st = instStats(c);
    noise += st.noise;
    if (escape) gain += 1 + st.dist;
    else {
      gain += st.progress;
      for (const f of st.fx) {
        if (f.t === 'chain') gain += f.per;
        else if (f.t === 'afterKind' || f.t === 'nth' || f.t === 'quiet') gain += f.bonus * 0.5;
        else if (f.t === 'noiseScale') gain += 3 * f.mul;
        else if (f.t === 'cap') noise -= f.add * 0.7;
      }
    }
  }
  return { count: uids.length, noise, gain, tools };
}

/**
 * 还差 rest，牌库里剩 pile，整副牌是 deck：稳着打大概还要几个回合（期望值，带小数）。
 * 一回合的噪音预算是 cap：剩下的牌噪音加起来不超过预算就全翻完（算牌算得出来），不然按比例翻一部分；翻完了洗回来接着翻
 */
function estTurns(rest: number, pile: Pile, deck: Pile, cap: number): number {
  if (rest <= 1e-9) return 0;
  let pg = pile.gain;
  let pn = pile.noise;
  let pc = pile.count;
  let pt = pile.tools;
  const dn = Math.max(deck.noise, 0.35 * deck.count);
  for (let t = 1; t <= 12; t++) {
    let budget = cap;
    let y = 0;
    /** 这一回合翻了几张、其中几张工具 */
    let flipped = 0;
    let tools = 0;
    if (pc > 0.01) {
      if (pn <= budget) {
        y += pg;
        flipped += pc;
        tools += pt;
        budget -= Math.max(0, pn);
        pg = 0;
        pn = 0;
        pc = 0;
        pt = 0;
      } else {
        const frac = Math.max(0, Math.min(1, (budget - 0.8) / pn));
        y += pg * frac;
        flipped += pc * frac;
        tools += pt * frac;
        pg -= pg * frac;
        pc -= pc * frac;
        pt -= pt * frac;
        pn -= pn * frac;
        budget = 0;
      }
    }
    if (pc <= 0.01 && budget > 0.8 && deck.count > 0) {
      const frac = Math.max(0, Math.min(1, (budget - 0.8) / dn));
      y += deck.gain * frac;
      flipped += deck.count * frac;
      tools += deck.tools * frac;
      pg = deck.gain * (1 - frac);
      pn = dn * (1 - frac);
      pc = deck.count * (1 - frac);
      pt = deck.tools * (1 - frac);
    }
    if (flipped > 0) y += hotSum(flipped) * (tools / flipped);
    // 最后一个回合只用掉一部分：按比例算（实际是整回合，但产量有波动——期望上再加半个回合，见 value）
    if (rest <= y) return Math.max(1, t - 1 + rest / Math.max(y, 1e-6) + 0.5);
    rest -= y;
  }
  return 12.5;
}

function livePile(s: RaidState, escape: boolean): Pile {
  return pileOf(s, s.cards.filter((c) => !c.gone && !s.exhausted.includes(c.uid)).map((c) => c.uid), escape);
}

/** 多背几件战利品之后的整副牌 */
function withLoot(deck: Pile, loot: readonly string[]): Pile {
  let noise = deck.noise;
  for (const id of loot) noise += lootDef(id).noise;
  return { count: deck.count + loot.length, noise, gain: deck.gain, tools: deck.tools };
}

/** 现在叫撤离，奔逃大概要多吃几格警戒（不丢东西的话）。extra：假设再多背这几件 */
export function escapeHeat(s: RaidState, extra: readonly string[] = [], moreRooms = 0): number {
  const deck = withLoot(livePile(s, true), extra);
  const need = s.tuning.escapeBase + s.tuning.escapePerRoom * (s.cleared + moreRooms);
  return Math.max(0, estTurns(need, deck, deck, s.tuning.cap) - s.tuning.escapeClock);
}

/** 进这间房大概要多吃几格警戒（超时的 + 进门的；通风管是 −1） */
export function roomHeat(s: RaidState, spec: RoomSpec, extra: readonly string[] = []): number {
  if (spec.rest) return s.heat > 0 ? -1 : 0;
  const deck = withLoot(livePile(s, false), extra);
  return Math.max(0, estTurns(spec.need, deck, deck, spec.cap) - spec.clock) + spec.enterHeat;
}

/** 打一回合里的一步 */
function turnStep(s: RaidState, bot: Bot): void {
  const room = s.room!;
  const escaping = s.phase === 'escape';
  const cap = room.spec.cap;
  const live = s.cards.filter((c) => !c.gone && !s.exhausted.includes(c.uid)).map((c) => c.uid);
  const deck = pileOf(s, live, escaping);
  const pile = pileOf(s, s.draw.length > 0 ? s.draw : s.discard, escaping);
  const R = room.spec.need - room.progress;
  /** 这一回合之后还剩几个不超时的回合 */
  const T = room.spec.clock - room.turns - 1;
  const D = heatDollars(s, bot);
  const bonus = escaping ? 0 : s.tuning.speedCash * (s.tier + 1);
  /** 这一回合结束时还差 rest、牌库剩 left：往后值多少钱（省下的回合换现金，超时的回合换警戒） */
  const value = (rest: number, left: Pile, extraHeat = 0): number => {
    const turns = estTurns(rest, left, deck, cap);
    return bonus * Math.max(0, T - turns) - D * pain(s, bot, extraHeat + Math.max(0, turns - T));
  };
  /** 牌库少掉一张平均的牌 */
  const minusOne = (pl: Pile, gain: number): Pile =>
    pl.count <= 1 ? { count: 0, noise: 0, gain: 0, tools: 0 } : { count: pl.count - 1, noise: pl.noise - pl.noise / pl.count, gain: Math.max(0, pl.gain - gain), tools: pl.tools - pl.tools / pl.count };

  if (s.pending !== null) {
    if (s.pending.t === 'bustDrop') {
      const c = cardOf(s, s.pending.uid);
      // 认了：这回合白干；丢掉：只少一件东西
      if (value(R - s.turn.gain, pile) - lootValue(c) >= value(R, pile)) dropLast(s);
      else resolvePending(s, null);
      return;
    }
    // 抛砖引玉：进度正缺、或者噪音压得慌时，销毁最不值钱的那件
    const opts = s.pending.options.map((u) => cardOf(s, u)).sort((a, b) => lootValue(a) - lootValue(b));
    const cheapest = opts[0]!;
    const g0 = s.turn.gain;
    const worth = value(R - g0 - s.pending.bonus, pile) - value(R - g0, pile) + (s.turn.noise >= capNow(s) - 2 ? D * 0.4 : 0);
    resolvePending(s, worth > lootValue(cheapest) ? cheapest.uid : null);
    return;
  }

  // 奔逃时刚翻出一件战利品（还没爆）：它占的噪音预算值不值它的售价
  if (escaping && s.row.length > 0) {
    const last = cardOf(s, s.row[s.row.length - 1]!);
    const noise = s.turn.rowNoise[s.turn.rowNoise.length - 1] ?? 0;
    if (last.loot && noise > 0) {
      const perNoise = deck.gain / Math.max(deck.noise, 0.35 * deck.count);
      const rest = R - s.turn.gain;
      if (value(rest, pile) - lootValue(last) > value(rest + noise * perNoise, pile)) {
        dropLast(s);
        return;
      }
    }
  }

  if (s.draw.length === 0 && s.discard.length === 0) {
    bank(s);
    return;
  }
  let [p, avg] = flipOutlook(s);
  const g = s.turn.gain;
  const stop = value(R - g, pile);
  const after = (): number => value(R - g - Math.min(avg, Math.max(0, R - g)), minusOne(pile, avg));
  const wants = after() > stop + 1e-9;
  // 手法：拿不准就看一眼；看见会爆的就压到底下；又悬又缺就消音
  if (bot.useGadgets && wants) {
    if (p > 0.15 && p < 0.8 && canUse(s, 'peek')) {
      useGadget(s, 'peek');
      [p, avg] = flipOutlook(s);
    }
    if (p >= 1 && s.revealed > 0 && canUse(s, 'bury')) {
      useGadget(s, 'bury');
      return;
    }
    if (p >= 0.3 && p < 1 && canUse(s, 'muffle')) {
      useGadget(s, 'muffle');
      [p, avg] = flipOutlook(s);
    }
  }
  if (s.row.length === 0 && p < 1) {
    flip(s);
    return;
  }
  const go = p * (value(R, minusOne(pile, 0)) - bot.bustFear * D * 0.2) + (1 - p) * after();
  if (DEBUG && p > 0) console.log(`   [bot] p ${(p * 100).toFixed(0)}% avg ${avg.toFixed(1)} R ${R} g ${g} T ${T} D ${D.toFixed(0)} | stop ${stop.toFixed(0)} (turns ${estTurns(R - g, pile, deck, cap)}) go ${go.toFixed(0)} = bust ${value(R, minusOne(pile, 0)).toFixed(0)} (turns ${estTurns(R, minusOne(pile, 0), deck, cap)}) / ok ${after().toFixed(0)} | pile n${pile.noise.toFixed(1)} g${pile.gain.toFixed(1)} c${pile.count} deck n${deck.noise.toFixed(1)} g${deck.gain.toFixed(1)} c${deck.count}`);
  // 不爆的牌（p = 0）只要还差进度就白翻
  if ((p <= 0 && R - g > 0) || go > stop + 1e-9) flip(s);
  else bank(s);
}

function insureBest(s: RaidState): void {
  // 保险箱：先清空，再把最值钱的几样锁进去（战利品按售价，牌按黑市价）
  const worth = (c: CardInst): number => (c.loot ? lootValue(c) : c.origin === 'crew' ? -1 : cardDef(c.id).price * (c.origin === 'gear' ? 1 : 0.5));
  for (const c of s.cards) if (c.insured) toggleInsure(s, c.uid);
  const ranked = s.cards.filter((c) => !c.gone && worth(c) > 0).sort((a, b) => worth(b) - worth(a));
  for (const c of ranked.slice(0, s.safeSlots)) toggleInsure(s, c.uid);
}

export interface PlayHooks {
  /** 每做一个"大决定"之前调（拿不拿、撤不撤）：验收 D 用它来数旗鼓相当的决定 */
  onDecision?(kind: 'take' | 'route', s: RaidState, options: readonly ((c: RaidState) => void)[]): void;
}

/** 从现在的状态把这一趟打完 */
export function finishRaid(s: RaidState, bot: Bot, hooks: PlayHooks = {}, maxSteps = 5000): void {
  for (let guard = 0; s.phase !== 'done' && guard < maxSteps; guard++) {
    if (s.phase === 'route') {
      if (hooks.onDecision !== undefined && canExtract(s) && s.routes.length > 0) {
        const pick = bot.route(s);
        const go = pick === 'extract' ? defaultRoute(s) : pick;
        hooks.onDecision('route', s, [(c) => void extract(c), (c) => void chooseRoute(c, go)]);
      }
      const r = s.routes.length === 0 ? 'extract' : bot.route(s);
      if (r === 'extract' && canExtract(s)) extract(s);
      else chooseRoute(s, r === 'extract' ? defaultRoute(s) : r);
    } else if (s.phase === 'loot') {
      const o = s.offer!;
      for (let i = 0; i < o.items.length; i++) {
        if (o.items[i]!.state !== 'pending') continue;
        hooks.onDecision?.('take', s, [(c) => void takeLoot(c, i), (c) => void skipLoot(c, i)]);
        if (bot.take(s, o.items[i]!.id)) takeLoot(s, i);
        else skipLoot(s, i);
      }
      if (!o.drafted) {
        let best = -1;
        let bestScore = 0;
        o.draft.forEach((id, i) => {
          const sc = bot.draftScore(s, id);
          if (sc > bestScore) {
            bestScore = sc;
            best = i;
          }
        });
        if (best >= 0) draftCard(s, best);
      }
      insureBest(s);
      proceed(s);
    } else {
      turnStep(s, bot);
    }
  }
}

function defaultRoute(s: RaidState): number {
  return Math.max(0, s.routes.findIndex((r) => r.type === 'patrol' || r.type === 'laser'));
}

// ───────────────────────── 几种性格 ─────────────────────────

const GENERIC_DRAFT: Readonly<Record<string, number>> = {
  hydraulic: 6, steady: 6, thirdhand: 7, masterkey: 7, lance: 3, chaindrill: 4, shaped: 4, jammer: 8, terminal: 4, camloop: 7,
  catstep: 8, rappel: 5, smoke: 5, hideout: 6, wealthgod: 2, counterweight: 1, falsebottom: 3, brickbait: 1, appraisal: 1,
};
const PAYOFF_DRAFT: Readonly<Record<string, number>> = {
  ...GENERIC_DRAFT, wealthgod: 10, counterweight: 9, falsebottom: 10, brickbait: 6, appraisal: 7, jammer: 9, catstep: 9,
};

export interface BotOptions {
  name?: string;
  /** 'none' 一件不拿 / 'all' 全拿 / 'smart' 看性价比、看背上它还跑不跑得掉 */
  loot?: 'none' | 'all' | 'smart';
  /** 做完几间房就撤（到不了就走到底）；0 = 看情况 */
  depth?: number;
  /** 看情况：给自己留几格警戒的余量（预计的警戒 + 余量 不超过上限才继续 / 才拿） */
  margin?: number;
  style?: 'cautious' | 'greedy';
  payoff?: boolean;
  gadgets?: boolean;
}

export function makeBot(o: BotOptions = {}): Bot {
  const style = o.style ?? 'cautious';
  const loot = o.loot ?? 'smart';
  const greedy = style === 'greedy';
  const margin = o.margin ?? (greedy ? 0.9 : 1.7);
  const depth = o.depth ?? 0;
  const order: readonly RoomSpec['type'][] = greedy ? ['red', 'vault', 'laser', 'patrol', 'vent'] : ['vault', 'laser', 'patrol', 'red', 'vent'];
  const table = o.payoff === true ? PAYOFF_DRAFT : GENERIC_DRAFT;
  /** 走这条路、再奔逃出去，预计警戒会到多少 */
  const projected = (s: RaidState, spec: RoomSpec): number => {
    const h = Math.max(0, s.heat + roomHeat(s, spec));
    // 进去多半会再背上一两件：按这间房最吵的那件估
    const bring = loot === 'none' || spec.loot.length === 0 ? [] : [spec.loot[0]!];
    return h + escapeHeat(s, bring, spec.rest ? 0 : 1);
  };
  return {
    name: o.name ?? `${style}/${loot}${depth > 0 ? `/d${depth}` : ''}${o.payoff === true ? '/财神' : ''}`,
    bustFear: greedy ? 0 : 1,
    capturePanic: 8,
    heatPrice: greedy ? [0.08, 0.12, 0.2, 0.45, 1] : [0.1, 0.15, 0.25, 0.5, 1],
    heatFloor: greedy ? 160 : 220,
    leaveAt: margin,
    useGadgets: o.gadgets ?? true,
    take(s, id) {
      if (loot === 'none') return false;
      if (loot === 'all') return true;
      const l = LOOT[id]!;
      // 背上它之后奔逃还跑不跑得掉
      if (s.heat + escapeHeat(s, [id]) > s.tuning.maxHeat - margin - 0.3) return false;
      return l.value / Math.max(1, l.noise) >= (greedy ? 70 : 100);
    },
    route(s) {
      const limit = s.tuning.maxHeat - margin;
      if (depth > 0) {
        if (s.cleared >= depth) return 'extract';
        // 按固定深度走：挑预计最不吃警戒的那条正经房间
        let best = -1;
        let bestH = Infinity;
        s.routes.forEach((r, i) => {
          const h = r.rest ? 99 : projected(s, r) + (order.indexOf(r.type) * 0.05);
          if (h < bestH) {
            bestH = h;
            best = i;
          }
        });
        return Math.max(0, best);
      }
      // 警戒高了先钻通风管
      const vent = s.routes.findIndex((r) => r.rest);
      if (vent >= 0 && s.heat >= 2) return vent;
      for (const t of order) {
        const i = s.routes.findIndex((r) => r.type === t);
        if (i < 0) continue;
        if (projected(s, s.routes[i]!) <= limit) return i;
      }
      if (s.cleared >= 1) return 'extract';
      // 第一间：没得撤，挑最稳的
      let best = 0;
      let bestH = Infinity;
      s.routes.forEach((r, i) => {
        const h = projected(s, r);
        if (h < bestH) {
          bestH = h;
          best = i;
        }
      });
      return best;
    },
    draftScore(_s, id) {
      return table[id] ?? 0;
    },
  };
}

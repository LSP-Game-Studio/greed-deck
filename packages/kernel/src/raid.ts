// 一趟行动的规则内核：纯数据 + 纯函数式的操作（改传进来的状态，返回这一步发生了什么）。不碰 DOM、不读时钟。
//
// 一趟 = 选路 → 房间（一回合一回合地翻牌）→ 分赃（拿不拿、三选一、上保险）→ 选路 / 撤离 → 奔逃 → 结束。
// 回合：从牌库顶一张一张翻。每张牌加噪音、加进度（奔逃时加步数）。随时可以收手，把这一回合的进度记下来；
//   噪音超过上限 = 爆牌：这一回合的进度作废、警戒 +1。巡逻钟走完还没做完，每回合再 +1 警戒。警戒到顶 = 被抓。
// 战利品拿了就洗进牌库：翻到它只出声、不干活。
import { t } from '@dream/i18n';
import { CREW_DECK, cardDef, lootDef, statsOf } from './cards';
import type { CardStats, ToolKind } from './cards';
import type { Rng } from './rng';
import { createRng, shuffleInPlace } from './rng';
import { TUNING, escapeSpec, rollDraft, rollRoutes, streakBonus } from './rooms';
import type { RoomSpec, Tuning } from './rooms';

export type Origin = 'crew' | 'gear' | 'draft' | 'loot';

export interface CardInst {
  uid: number;
  /** 牌的 id 或战利品的 id */
  id: string;
  loot: boolean;
  up: boolean;
  origin: Origin;
  /** 锁进保险箱：被抓也带得走 */
  insured: boolean;
  /** 带进来的装备牌：仓库里那一张的编号；别的是 -1 */
  stashUid: number;
  /** 战利品：鉴定加的售价百分比 */
  bonusPct: number;
  /** 战利品：碎过了（售价减半） */
  broken: boolean;
  /** 不在这一趟里了（奔逃时丢掉、被销毁） */
  gone: boolean;
}

export interface TurnState {
  noise: number;
  capBonus: number;
  /** 这一回合攒下的进度（奔逃：步数），收手才算数 */
  gain: number;
  lootFlipped: number;
  silenceNextLoot: boolean;
  bustShield: boolean;
  /** 翻出过"藏身处"：收手时噪音不超过它就降警戒；没有是 -1 */
  coolMax: number;
  /** 翻开的那一排里每张牌实际加了多少噪音、多少进度 */
  rowNoise: number[];
  rowGain: number[];
}

export type Pending =
  /** 抛砖引玉：选一张翻出的战利品销毁，或者不销毁 */
  | { t: 'sacrifice'; bonus: number; options: number[] }
  /** 奔逃时翻出战利品爆了：丢掉它就不算爆 */
  | { t: 'bustDrop'; uid: number };

export interface RoomState {
  spec: RoomSpec;
  progress: number;
  /** 已经用掉的回合 */
  turns: number;
}

export interface LootOffer {
  items: { id: string; state: 'pending' | 'taken' | 'skipped' }[];
  draft: string[];
  drafted: boolean;
  from: string;
}

export type Phase = 'route' | 'room' | 'loot' | 'escape' | 'done';

export interface GadgetCharges {
  peek: number;
  bury: number;
  muffle: number;
}
export type GadgetId = keyof GadgetCharges;

export interface RaidStats {
  turns: number;
  flips: number;
  busts: number;
  maxHeat: number;
  /** 警戒是从哪来的（调参看的）：超时 / 进门；其中奔逃时吃的 */
  heatOvertime: number;
  heatEnter: number;
  heatEscape: number;
}

export interface RaidState {
  rng: Rng;
  tuning: Tuning;
  phase: Phase;
  outcome: 'extracted' | 'caught' | null;
  heat: number;
  /** 现在在第几层（0 起）：选路时是"接下来要进的那一层" */
  tier: number;
  /** 做完了几间房（通风管不算） */
  cleared: number;
  cards: CardInst[];
  nextUid: number;
  /** 牌库：最后一个是牌库顶 */
  draw: number[];
  discard: number[];
  /** 这一回合翻开的那一排 */
  row: number[];
  /** 一次性的牌用过了放这里 */
  exhausted: number[];
  /** 牌库顶有几张是亮着的 */
  revealed: number;
  room: RoomState | null;
  routes: RoomSpec[];
  turn: TurnState;
  pending: Pending | null;
  offer: LootOffer | null;
  gadgets: GadgetCharges;
  safeSlots: number;
  /** 顺手摸的现金（手脚快的奖励）：不进牌库、没有噪音；撤出去才算数 */
  pocket: number;
  stats: RaidStats;
}

export type RaidEvent =
  | { t: 'enter'; room: RoomSpec }
  | { t: 'shuffle'; count: number }
  | { t: 'flip'; uid: number; noiseDelta: number; gain: number; noise: number; cap: number; turnGain: number; position: number }
  | { t: 'peek'; uid: number }
  | { t: 'appraise'; uid: number; pct: number }
  | { t: 'pending'; pending: Pending }
  | { t: 'sacrifice'; uid: number | null; bonus: number }
  | { t: 'drop'; uid: number; value: number }
  | { t: 'bust'; shielded: boolean; lost: number; broke: number[] }
  | { t: 'bank'; gain: number; progress: number; need: number }
  | { t: 'heat'; delta: number; heat: number; why: 'overtime' | 'enter' | 'cool' | 'rest' }
  | { t: 'cleared'; room: RoomSpec; spare: number; cash: number }
  | { t: 'gadget'; id: GadgetId }
  | { t: 'take'; uid: number }
  | { t: 'draft'; uid: number }
  | { t: 'escape'; need: number }
  | { t: 'extracted' }
  | { t: 'caught' };

export class RuleError extends Error {}

function fail(message: string): never {
  throw new RuleError(message);
}

export interface RaidSetup {
  seed: number;
  /** 带进来的装备牌 */
  gear?: readonly { id: string; up: boolean; stashUid: number }[];
  gadgets?: GadgetCharges;
  safeSlots?: number;
  tuning?: Tuning;
  /** 班底牌里哪些强化过（牌 id） */
  crewUp?: readonly string[];
}

function freshTurn(): TurnState {
  return { noise: 0, capBonus: 0, gain: 0, lootFlipped: 0, silenceNextLoot: false, bustShield: false, coolMax: -1, rowNoise: [], rowGain: [] };
}

export function createRaid(setup: RaidSetup): RaidState {
  const rng = createRng(setup.seed);
  const tuning = setup.tuning ?? TUNING;
  const s: RaidState = {
    rng,
    tuning,
    phase: 'route',
    outcome: null,
    heat: 0,
    tier: 0,
    cleared: 0,
    cards: [],
    nextUid: 1,
    draw: [],
    discard: [],
    row: [],
    exhausted: [],
    revealed: 0,
    room: null,
    routes: [],
    turn: freshTurn(),
    pending: null,
    offer: null,
    gadgets: { ...(setup.gadgets ?? { peek: 2, bury: 1, muffle: 1 }) },
    safeSlots: setup.safeSlots ?? 1,
    pocket: 0,
    stats: { turns: 0, flips: 0, busts: 0, maxHeat: 0, heatOvertime: 0, heatEnter: 0, heatEscape: 0 },
  };
  const crewUp = setup.crewUp ?? [];
  for (const id of CREW_DECK) addCard(s, id, false, 'crew', crewUp.includes(id), -1);
  for (const g of setup.gear ?? []) addCard(s, g.id, false, 'gear', g.up, g.stashUid);
  s.routes = rollRoutes(rng, 0, tuning);
  return s;
}

function addCard(s: RaidState, id: string, loot: boolean, origin: Origin, up: boolean, stashUid: number): CardInst {
  const inst: CardInst = { uid: s.nextUid++, id, loot, up, origin, insured: false, stashUid, bonusPct: 0, broken: false, gone: false };
  s.cards.push(inst);
  s.discard.push(inst.uid);
  return inst;
}

export function cardOf(s: RaidState, uid: number): CardInst {
  const c = s.cards[uid - 1];
  if (c === undefined || c.uid !== uid) throw new Error(`没有这张牌：${uid}`);
  return c;
}

export function instStats(c: CardInst): CardStats {
  return statsOf(cardDef(c.id), c.up);
}

/** 一件战利品现在值多少 */
export function lootValue(c: CardInst): number {
  return Math.round(lootDef(c.id).value * (1 + c.bonusPct / 100) * (c.broken ? 0.5 : 1));
}

/** 还在这一趟里的牌 */
export function liveCards(s: RaidState): CardInst[] {
  return s.cards.filter((c) => !c.gone);
}

/** 包里的战利品 */
export function bagLoot(s: RaidState): CardInst[] {
  return s.cards.filter((c) => c.loot && !c.gone);
}

export function bagValue(s: RaidState): number {
  let v = 0;
  for (const c of s.cards) if (c.loot && !c.gone) v += lootValue(c);
  return v;
}

/** 这一回合的噪音上限 */
export function capNow(s: RaidState): number {
  return (s.room?.spec.cap ?? s.tuning.cap) + s.turn.capBonus;
}

function inTurn(s: RaidState): boolean {
  return (s.phase === 'room' || s.phase === 'escape') && s.room !== null;
}

/** 把所有还在的牌洗成一摞（进房间、开始奔逃时） */
function reshuffleAll(s: RaidState, ev: RaidEvent[]): void {
  s.draw = s.cards.filter((c) => !c.gone && !s.exhausted.includes(c.uid)).map((c) => c.uid);
  s.discard = [];
  s.row = [];
  s.revealed = 0;
  shuffleInPlace(s.rng, s.draw);
  ev.push({ t: 'shuffle', count: s.draw.length });
}

/** 牌库空了就把弃牌堆洗回来。返回还有没有牌可翻 */
function refill(s: RaidState, ev: RaidEvent[]): boolean {
  if (s.draw.length > 0) return true;
  if (s.discard.length === 0) return false;
  s.draw = s.discard;
  s.discard = [];
  s.revealed = 0;
  shuffleInPlace(s.rng, s.draw);
  ev.push({ t: 'shuffle', count: s.draw.length });
  return true;
}

function addHeat(s: RaidState, delta: number, why: 'overtime' | 'enter' | 'cool' | 'rest', ev: RaidEvent[]): void {
  const before = s.heat;
  s.heat = Math.max(0, Math.min(s.tuning.maxHeat, s.heat + delta));
  if (s.heat !== before) ev.push({ t: 'heat', delta: s.heat - before, heat: s.heat, why });
  if (delta > 0) {
    if (why === 'overtime') s.stats.heatOvertime += delta;
    else if (why === 'enter') s.stats.heatEnter += delta;
    if (s.phase === 'escape') s.stats.heatEscape += delta;
  }
  if (s.heat > s.stats.maxHeat) s.stats.maxHeat = s.heat;
}

function checkCaught(s: RaidState, ev: RaidEvent[]): boolean {
  if (s.phase === 'done') return s.outcome === 'caught';
  if (s.heat < s.tuning.maxHeat) return false;
  s.phase = 'done';
  s.outcome = 'caught';
  s.pending = null;
  ev.push({ t: 'caught' });
  return true;
}

// ───────────────────────── 选路 ─────────────────────────

/** 现在能不能叫撤离（选路时，至少做完一间房） */
export function canExtract(s: RaidState): boolean {
  return s.phase === 'route' && s.cleared >= 1;
}

export function chooseRoute(s: RaidState, index: number): RaidEvent[] {
  if (s.phase !== 'route') fail(t('现在不是选路的时候'));
  const spec = s.routes[index];
  if (spec === undefined) fail(t('没有这条路'));
  const ev: RaidEvent[] = [{ t: 'enter', room: spec }];
  if (spec.rest) {
    addHeat(s, -1, 'rest', ev);
    s.offer = { items: [], draft: rollDraft(s.rng, spec.draft), drafted: false, from: spec.name };
    s.phase = 'loot';
    return ev;
  }
  s.room = { spec, progress: 0, turns: 0 };
  s.turn = freshTurn();
  s.phase = 'room';
  reshuffleAll(s, ev);
  if (spec.enterHeat > 0) {
    addHeat(s, spec.enterHeat, 'enter', ev);
    checkCaught(s, ev);
  }
  return ev;
}

function startEscape(s: RaidState, ev: RaidEvent[]): void {
  const spec = escapeSpec(s.cleared, s.tuning);
  s.room = { spec, progress: 0, turns: 0 };
  s.turn = freshTurn();
  s.offer = null;
  s.phase = 'escape';
  ev.push({ t: 'escape', need: spec.need });
  reshuffleAll(s, ev);
}

/** 叫撤离：开始奔逃 */
export function extract(s: RaidState): RaidEvent[] {
  if (!canExtract(s)) fail(t('现在不能撤离'));
  const ev: RaidEvent[] = [];
  startEscape(s, ev);
  return ev;
}

/** 房间里放弃：两回合之间可以扔下这间房直接跑（这间房的东西就没了） */
export function canAbort(s: RaidState): boolean {
  return s.phase === 'room' && s.row.length === 0 && s.pending === null;
}

export function abortRoom(s: RaidState): RaidEvent[] {
  if (!canAbort(s)) fail(t('现在不能放弃'));
  const ev: RaidEvent[] = [];
  startEscape(s, ev);
  return ev;
}

// ───────────────────────── 回合 ─────────────────────────

export function canFlip(s: RaidState): boolean {
  return inTurn(s) && s.pending === null && (s.draw.length > 0 || s.discard.length > 0);
}

export function canBank(s: RaidState): boolean {
  return inTurn(s) && s.pending === null;
}

/** 翻一张 */
export function flip(s: RaidState): RaidEvent[] {
  if (!canFlip(s)) fail(t('现在不能翻牌'));
  const ev: RaidEvent[] = [];
  refill(s, ev);
  const uid = s.draw.pop()!;
  if (s.revealed > 0) s.revealed--;
  const c = cardOf(s, uid);
  const escaping = s.phase === 'escape';
  const turn = s.turn;
  const position = s.row.length + 1;
  const prev = s.row.length > 0 ? cardOf(s, s.row[s.row.length - 1]!) : null;
  let noiseDelta = 0;
  let gain = 0;
  let pending: Pending | null = null;

  if (c.loot) {
    noiseDelta = turn.silenceNextLoot ? 0 : lootDef(c.id).noise;
    turn.silenceNextLoot = false;
    turn.noise += noiseDelta;
    turn.lootFlipped++;
  } else {
    const d = cardDef(c.id);
    const st = statsOf(d, c.up);
    const before = turn.noise;
    turn.noise = Math.max(0, turn.noise + st.noise);
    noiseDelta = turn.noise - before;
    gain = (escaping ? 1 + st.dist : st.progress) + streakBonus(position, s.tuning);
    for (const f of st.fx) {
      switch (f.t) {
        case 'chain': {
          if (escaping) break;
          let n = 0;
          for (const r of s.row) {
            const rc = cardOf(s, r);
            if (!rc.loot && cardDef(rc.id).kind === f.kind) n++;
          }
          gain += n * f.per;
          break;
        }
        case 'afterKind':
          if (!escaping && prev !== null && !prev.loot && cardDef(prev.id).kind === f.kind) gain += f.bonus;
          break;
        case 'nth':
          if (!escaping && position >= f.n) gain += f.bonus;
          break;
        case 'cap':
          turn.capBonus += f.add;
          break;
        case 'peek':
          if (refill(s, ev)) {
            s.revealed = Math.max(s.revealed, 1);
            ev.push({ t: 'peek', uid: s.draw[s.draw.length - 1]! });
          }
          break;
        case 'noiseScale':
          if (!escaping) gain += Math.floor(turn.noise * f.mul);
          break;
        case 'perLoot':
          if (!escaping) gain += turn.lootFlipped * f.bonus;
          break;
        case 'silenceNextLoot':
          turn.silenceNextLoot = true;
          break;
        case 'appraise':
          if (prev !== null && prev.loot) {
            prev.bonusPct += f.pct;
            ev.push({ t: 'appraise', uid: prev.uid, pct: f.pct });
          }
          break;
        case 'quiet':
          if (!escaping && turn.noise <= f.max) gain += f.bonus;
          break;
        case 'bustShield':
          turn.bustShield = true;
          break;
        case 'sacrifice': {
          const options = s.row.filter((r) => cardOf(s, r).loot);
          if (options.length > 0) pending = { t: 'sacrifice', bonus: escaping ? 1 : f.bonus, options };
          break;
        }
        case 'cool':
          turn.coolMax = Math.max(turn.coolMax, f.max);
          break;
      }
    }
  }
  s.row.push(uid);
  turn.rowNoise.push(noiseDelta);
  turn.rowGain.push(gain);
  turn.gain += gain;
  s.stats.flips++;
  const cap = capNow(s);
  ev.push({ t: 'flip', uid, noiseDelta, gain, noise: turn.noise, cap, turnGain: turn.gain, position });

  if (turn.noise > cap) {
    if (escaping && c.loot) {
      // 奔逃时最后一下还来得及割肉
      s.pending = { t: 'bustDrop', uid };
      ev.push({ t: 'pending', pending: s.pending });
      return ev;
    }
    bust(s, ev);
    return ev;
  }
  if (pending !== null) {
    s.pending = pending;
    ev.push({ t: 'pending', pending });
    return ev;
  }
  autoFinish(s, ev);
  return ev;
}

/** 够数了就自动收手（门开了没必要再翻） */
function autoFinish(s: RaidState, ev: RaidEvent[]): void {
  const room = s.room;
  if (room === null || s.pending !== null) return;
  if (room.progress + s.turn.gain >= room.spec.need) bankInner(s, ev);
}

/** 这一回合收场：翻开的牌进弃牌堆（一次性的不回来），回合数 +1，超时加警戒 */
function endTurn(s: RaidState, done: boolean, ev: RaidEvent[]): void {
  for (const uid of s.row) {
    const c = cardOf(s, uid);
    if (c.gone) continue;
    if (!c.loot && cardDef(c.id).exhaust) s.exhausted.push(uid);
    else s.discard.push(uid);
  }
  s.row = [];
  s.turn = freshTurn();
  s.stats.turns++;
  const room = s.room!;
  room.turns++;
  if (!done && room.turns >= room.spec.clock) addHeat(s, 1, 'overtime', ev);
}

function bust(s: RaidState, ev: RaidEvent[]): void {
  const t = s.turn;
  const room = s.room!;
  const broke: number[] = [];
  for (const uid of s.row) {
    const c = cardOf(s, uid);
    if (c.loot && !c.broken && lootDef(c.id).fragile) {
      c.broken = true;
      broke.push(uid);
    }
  }
  s.stats.busts++;
  s.pending = null;
  // 爆牌：这一回合白干（烟雾弹保得住进度）。警戒不直接涨——涨的是时间：白干的这一回合照样算在巡逻钟上
  const kept = t.bustShield ? t.gain : 0;
  ev.push({ t: 'bust', shielded: t.bustShield, lost: t.gain - kept, broke });
  room.progress += kept;
  const done = room.progress >= room.spec.need;
  endTurn(s, done, ev);
  if (checkCaught(s, ev)) return;
  if (done) finishRoom(s, ev);
}

function bankInner(s: RaidState, ev: RaidEvent[]): void {
  const room = s.room!;
  const t = s.turn;
  room.progress += t.gain;
  ev.push({ t: 'bank', gain: t.gain, progress: room.progress, need: room.spec.need });
  if (t.coolMax >= 0 && t.noise <= t.coolMax) addHeat(s, -1, 'cool', ev);
  const done = room.progress >= room.spec.need;
  endTurn(s, done, ev);
  if (checkCaught(s, ev)) return;
  if (done) finishRoom(s, ev);
}

/** 进度够了：房间 → 分赃；奔逃 → 撤出去了 */
function finishRoom(s: RaidState, ev: RaidEvent[]): void {
  const room = s.room!;
  if (s.phase === 'escape') {
    s.phase = 'done';
    s.outcome = 'extracted';
    ev.push({ t: 'extracted' });
    return;
  }
  s.cleared++;
  const spare = Math.max(0, room.spec.clock - room.turns);
  const cash = spare * s.tuning.speedCash * (s.tier + 1);
  s.pocket += cash;
  ev.push({ t: 'cleared', room: room.spec, spare, cash });
  s.offer = { items: room.spec.loot.map((id) => ({ id, state: 'pending' as const })), draft: rollDraft(s.rng, room.spec.draft), drafted: false, from: room.spec.name };
  s.room = null;
  s.phase = 'loot';
}

/** 收手 */
export function bank(s: RaidState): RaidEvent[] {
  if (!canBank(s)) fail(t('现在不能收手'));
  const ev: RaidEvent[] = [];
  bankInner(s, ev);
  return ev;
}

/** 奔逃时：刚翻出来的是战利品，可以当场丢掉 */
export function canDrop(s: RaidState): boolean {
  if (s.phase !== 'escape' || s.row.length === 0) return false;
  if (s.pending !== null && s.pending.t !== 'bustDrop') return false;
  return cardOf(s, s.row[s.row.length - 1]!).loot;
}

function removeFromRow(s: RaidState, uid: number): void {
  const i = s.row.indexOf(uid);
  if (i < 0) return;
  s.turn.noise = Math.max(0, s.turn.noise - (s.turn.rowNoise[i] ?? 0));
  s.row.splice(i, 1);
  s.turn.rowNoise.splice(i, 1);
  s.turn.rowGain.splice(i, 1);
  s.turn.lootFlipped = Math.max(0, s.turn.lootFlipped - 1);
}

export function dropLast(s: RaidState): RaidEvent[] {
  if (!canDrop(s)) fail(t('现在没有能丢的东西'));
  const uid = s.row[s.row.length - 1]!;
  const c = cardOf(s, uid);
  const ev: RaidEvent[] = [{ t: 'drop', uid, value: lootValue(c) }];
  removeFromRow(s, uid);
  c.gone = true;
  c.insured = false;
  s.pending = null;
  autoFinish(s, ev);
  return ev;
}

/** 待定的选择：抛砖引玉（choice = 要销毁的那张的 uid，或 null 不销毁）；奔逃爆牌（null = 认了） */
export function resolvePending(s: RaidState, choice: number | null): RaidEvent[] {
  const p = s.pending;
  if (p === null) fail(t('没有待定的选择'));
  const ev: RaidEvent[] = [];
  if (p.t === 'bustDrop') {
    if (choice !== null) return dropLast(s);
    bust(s, ev);
    return ev;
  }
  s.pending = null;
  if (choice !== null) {
    if (!p.options.includes(choice)) fail(t('不能销毁这一张'));
    const c = cardOf(s, choice);
    removeFromRow(s, choice);
    c.gone = true;
    c.insured = false;
    s.turn.gain += p.bonus;
    ev.push({ t: 'sacrifice', uid: choice, bonus: p.bonus });
  } else {
    ev.push({ t: 'sacrifice', uid: null, bonus: 0 });
  }
  autoFinish(s, ev);
  return ev;
}

// ───────────────────────── 手法 ─────────────────────────

export function canUse(s: RaidState, id: GadgetId): boolean {
  if (!inTurn(s) || s.pending !== null || s.gadgets[id] <= 0) return false;
  if (id === 'peek') return s.revealed === 0 && (s.draw.length > 0 || s.discard.length > 0);
  if (id === 'bury') return s.draw.length >= 2;
  return true;
}

/** 窥视：亮出牌库顶；压底：把牌库顶压到最底下；消音：本回合上限 +3 */
export function useGadget(s: RaidState, id: GadgetId): RaidEvent[] {
  if (!canUse(s, id)) fail(t('这个手法现在用不了'));
  const ev: RaidEvent[] = [{ t: 'gadget', id }];
  s.gadgets[id]--;
  if (id === 'peek') {
    refill(s, ev);
    s.revealed = 1;
    ev.push({ t: 'peek', uid: s.draw[s.draw.length - 1]! });
  } else if (id === 'bury') {
    const top = s.draw.pop()!;
    s.draw.unshift(top);
    s.revealed = Math.max(0, s.revealed - 1);
  } else {
    s.turn.capBonus += s.tuning.muffleCap;
  }
  return ev;
}

// ───────────────────────── 分赃 ─────────────────────────

export function takeLoot(s: RaidState, index: number): RaidEvent[] {
  const item = s.phase === 'loot' ? s.offer?.items[index] : undefined;
  if (item === undefined || item.state !== 'pending') fail(t('拿不了这一件'));
  item.state = 'taken';
  const inst = addCard(s, item.id, true, 'loot', false, -1);
  return [{ t: 'take', uid: inst.uid }];
}

export function skipLoot(s: RaidState, index: number): RaidEvent[] {
  const item = s.phase === 'loot' ? s.offer?.items[index] : undefined;
  if (item === undefined || item.state !== 'pending') fail(t('这一件已经定了'));
  item.state = 'skipped';
  return [];
}

/** 三选一：拿第几张 */
export function draftCard(s: RaidState, index: number): RaidEvent[] {
  const o = s.phase === 'loot' ? s.offer : null;
  if (o === null || o === undefined || o.drafted) fail(t('现在不能选牌'));
  const id = o.draft[index];
  if (id === undefined) fail(t('没有这张牌'));
  o.drafted = true;
  const inst = addCard(s, id, false, 'draft', false, -1);
  return [{ t: 'draft', uid: inst.uid }];
}

export function insuredCount(s: RaidState): number {
  let n = 0;
  for (const c of s.cards) if (c.insured && !c.gone) n++;
  return n;
}

/** 能不能上保险：班底牌丢不了，不用上 */
export function canInsure(s: RaidState, uid: number): boolean {
  if (s.phase !== 'loot' && s.phase !== 'route') return false;
  const c = cardOf(s, uid);
  if (c.gone || c.origin === 'crew') return false;
  return c.insured || insuredCount(s) < s.safeSlots;
}

export function toggleInsure(s: RaidState, uid: number): RaidEvent[] {
  if (!canInsure(s, uid)) fail(t('保险箱放不下了'));
  const c = cardOf(s, uid);
  c.insured = !c.insured;
  return [];
}

/** 分完赃：没表态的战利品算不拿，去选下一条路 */
export function proceed(s: RaidState): RaidEvent[] {
  if (s.phase !== 'loot' || s.offer === null) fail(t('现在不是分赃的时候'));
  for (const it of s.offer.items) if (it.state === 'pending') it.state = 'skipped';
  s.offer = null;
  s.room = null;
  s.tier++;
  s.routes = s.tier < s.tuning.tiers ? rollRoutes(s.rng, s.tier, s.tuning) : [];
  s.phase = 'route';
  return [];
}

// ───────────────────────── 读数 ─────────────────────────

/** 牌库里各样牌还有几张（界面的"牌库构成"和算牌用） */
export function pileCounts(s: RaidState, pile: readonly number[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const uid of pile) {
    const c = cardOf(s, uid);
    const key = c.loot ? `loot:${c.id}` : `${c.id}${c.up ? '+' : ''}`;
    m.set(key, (m.get(key) ?? 0) + 1);
  }
  return m;
}

/** 同类工具牌在翻开的那一排里有几张 */
export function rowKindCount(s: RaidState, kind: ToolKind): number {
  let n = 0;
  for (const uid of s.row) {
    const c = cardOf(s, uid);
    if (!c.loot && cardDef(c.id).kind === kind) n++;
  }
  return n;
}

export interface DeckTotals {
  count: number;
  /** 净噪音合计（消音的牌是负的） */
  noise: number;
  /** 牌面进度合计（不算连携和手热） */
  progress: number;
  /** 其中战利品几张 */
  loot: number;
}

/** 整副牌加起来（界面的"这副牌一轮能做多少、有多吵"） */
export function deckTotals(s: RaidState): DeckTotals {
  const t: DeckTotals = { count: 0, noise: 0, progress: 0, loot: 0 };
  for (const c of s.cards) {
    if (c.gone || s.exhausted.includes(c.uid)) continue;
    t.count++;
    if (c.loot) {
      t.loot++;
      t.noise += lootDef(c.id).noise;
    } else {
      const st = instStats(c);
      t.noise += st.noise;
      t.progress += st.progress;
    }
  }
  return t;
}

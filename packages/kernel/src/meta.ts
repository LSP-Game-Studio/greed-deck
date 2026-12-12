// 局外：永久仓库、出战的装备牌、黑市、保险箱。也是纯数据 + 纯操作，存档就是把 Meta 原样写成 JSON。
//
// 代价是真的：被抓时，这一趟没上保险的战利品、新拿的牌、带进去的装备牌全部没收。班底的 10 张丢不了。
// 局外的升级只加"能选的东西"（多带一张、多一格保险、多一次手法），不削减风险本身。
import { t } from '@dream/i18n';
import { CARD_LIST, cardDef, lootDef } from './cards';
import { createRaid, lootValue } from './raid';
import type { GadgetCharges, GadgetId, RaidState } from './raid';
import { createRng, pickWeighted, rngInt, rngNext } from './rng';
import type { Tuning } from './rooms';

export interface StashCard {
  uid: number;
  id: string;
  up: boolean;
}

export interface MarketItem {
  id: string;
  price: number;
  sold: boolean;
}

export interface MetaStats {
  raids: number;
  extracted: number;
  caught: number;
  bestHaul: number;
  totalCash: number;
}

export interface Meta {
  version: 1;
  cash: number;
  /** 下一趟是第几趟 */
  raidNum: number;
  stash: StashCard[];
  /** 出战带的装备牌（仓库里的编号） */
  loadout: number[];
  gearSlots: number;
  safeSlots: number;
  gadgets: GadgetCharges;
  market: MarketItem[];
  stats: MetaStats;
  nextUid: number;
  /** 局外随机（黑市、每趟的种子）用的状态 */
  seed: number;
}

export const META_LIMITS = {
  gearSlots: 5,
  safeSlots: 3,
  gadgets: { peek: 5, bury: 3, muffle: 2 } satisfies GadgetCharges,
  marketSize: 5,
} as const;

export const PRICES = {
  upgrade: 320,
  reroll: 80,
  /** 第 n 格的价钱（下标 = 现在有几格） */
  safeSlot: [0, 900, 2200],
  gearSlot: [0, 0, 0, 1000, 2400],
  gadget: { peek: 500, bury: 700, muffle: 900 } satisfies Record<GadgetId, number>,
} as const;

function metaRand(m: Meta): number {
  const r = createRng(m.seed);
  const x = rngNext(r);
  m.seed = r.s;
  return x;
}

export function createMeta(seed: number): Meta {
  const m: Meta = {
    version: 1,
    cash: 300,
    raidNum: 1,
    stash: [],
    loadout: [],
    gearSlots: 3,
    safeSlots: 1,
    gadgets: { peek: 2, bury: 1, muffle: 1 },
    market: [],
    stats: { raids: 0, extracted: 0, caught: 0, bestHaul: 0, totalCash: 0 },
    nextUid: 1,
    seed: seed >>> 0 || 1,
  };
  // 开局送一张装备牌：让"带进去的东西会丢"从第一趟起就是真的
  const first = addToStash(m, 'hydraulic', false);
  m.loadout.push(first.uid);
  rollMarket(m);
  return m;
}

export function addToStash(m: Meta, id: string, up: boolean): StashCard {
  const c: StashCard = { uid: m.nextUid++, id, up };
  m.stash.push(c);
  return c;
}

export function rollMarket(m: Meta): void {
  const r = createRng(m.seed);
  const out: MarketItem[] = [];
  const weights = [55, 35, 10];
  const rar = ['common', 'rare', 'mythic'] as const;
  for (let guard = 0; out.length < META_LIMITS.marketSize && guard < 200; guard++) {
    const rarity = rar[pickWeighted(r, weights)]!;
    const pool = CARD_LIST.filter((c) => c.rarity === rarity && !out.some((o) => o.id === c.id));
    if (pool.length === 0) continue;
    const c = pool[rngInt(r, pool.length)]!;
    out.push({ id: c.id, price: c.price, sold: false });
  }
  m.market = out;
  m.seed = r.s;
}

export type MetaResult = { ok: true } | { ok: false; why: string };
const OK: MetaResult = { ok: true };
function no(why: string): MetaResult {
  return { ok: false, why };
}

export function buyCard(m: Meta, index: number): MetaResult {
  const it = m.market[index];
  if (it === undefined || it.sold) return no(t('这件已经卖掉了'));
  if (m.cash < it.price) return no(t('钱不够（要 ${price}）', { price: it.price }));
  m.cash -= it.price;
  it.sold = true;
  const c = addToStash(m, it.id, false);
  if (m.loadout.length < m.gearSlots) m.loadout.push(c.uid);
  return OK;
}

export function rerollMarket(m: Meta): MetaResult {
  if (m.cash < PRICES.reroll) return no(t('钱不够（要 ${price}）', { price: PRICES.reroll }));
  m.cash -= PRICES.reroll;
  rollMarket(m);
  return OK;
}

export function upgradeCard(m: Meta, uid: number): MetaResult {
  const c = m.stash.find((x) => x.uid === uid);
  if (c === undefined) return no(t('仓库里没有这张牌'));
  if (c.up) return no(t('已经强化过了'));
  if (m.cash < PRICES.upgrade) return no(t('钱不够（要 ${price}）', { price: PRICES.upgrade }));
  m.cash -= PRICES.upgrade;
  c.up = true;
  return OK;
}

export function toggleLoadout(m: Meta, uid: number): MetaResult {
  const i = m.loadout.indexOf(uid);
  if (i >= 0) {
    m.loadout.splice(i, 1);
    return OK;
  }
  if (!m.stash.some((x) => x.uid === uid)) return no(t('仓库里没有这张牌'));
  if (m.loadout.length >= m.gearSlots) return no(t('最多带 {slots} 张装备牌', { slots: m.gearSlots }));
  m.loadout.push(uid);
  return OK;
}

export function safeSlotPrice(m: Meta): number | null {
  return m.safeSlots >= META_LIMITS.safeSlots ? null : (PRICES.safeSlot[m.safeSlots] ?? null);
}

export function buySafeSlot(m: Meta): MetaResult {
  const price = safeSlotPrice(m);
  if (price === null) return no(t('保险箱已经到顶了'));
  if (m.cash < price) return no(t('钱不够（要 ${price}）', { price }));
  m.cash -= price;
  m.safeSlots++;
  return OK;
}

export function gearSlotPrice(m: Meta): number | null {
  return m.gearSlots >= META_LIMITS.gearSlots ? null : (PRICES.gearSlot[m.gearSlots] ?? null);
}

export function buyGearSlot(m: Meta): MetaResult {
  const price = gearSlotPrice(m);
  if (price === null) return no(t('装备栏已经到顶了'));
  if (m.cash < price) return no(t('钱不够（要 ${price}）', { price }));
  m.cash -= price;
  m.gearSlots++;
  return OK;
}

export function gadgetPrice(m: Meta, id: GadgetId): number | null {
  return m.gadgets[id] >= META_LIMITS.gadgets[id] ? null : PRICES.gadget[id];
}

export function buyGadget(m: Meta, id: GadgetId): MetaResult {
  const price = gadgetPrice(m, id);
  if (price === null) return no(t('这个手法已经到顶了'));
  if (m.cash < price) return no(t('钱不够（要 ${price}）', { price }));
  m.cash -= price;
  m.gadgets[id]++;
  return OK;
}

/** 按现在的出战配置开一趟 */
export function startRaid(m: Meta, tuning?: Tuning): RaidState {
  const seed = Math.floor(metaRand(m) * 0xffffffff) >>> 0;
  const gear = m.loadout.map((uid) => m.stash.find((c) => c.uid === uid)).filter((c): c is StashCard => c !== undefined);
  return createRaid({
    seed,
    gear: gear.map((c) => ({ id: c.id, up: c.up, stashUid: c.uid })),
    gadgets: m.gadgets,
    safeSlots: m.safeSlots,
    ...(tuning !== undefined ? { tuning } : {}),
  });
}

export interface SettleLine {
  name: string;
  value: number;
  kept: boolean;
  insured: boolean;
  broken: boolean;
}

export interface Settlement {
  outcome: 'extracted' | 'caught';
  loot: SettleLine[];
  lootCash: number;
  lostCash: number;
  depthBonus: number;
  /** 顺手摸的现金（撤出去才有） */
  pocket: number;
  cash: number;
  /** 新入库的牌 */
  cardsKept: string[];
  /** 没带出来的新牌 */
  cardsLost: string[];
  /** 被没收的装备牌 */
  gearLost: string[];
  cleared: number;
}

/** 一趟结束：结算进仓库。只能对已经结束的一趟调，调一次 */
export function settleRaid(m: Meta, s: RaidState): Settlement {
  if (s.phase !== 'done' || s.outcome === null) throw new Error('这一趟还没结束');
  const out = s.outcome;
  const st: Settlement = { outcome: out, loot: [], lootCash: 0, lostCash: 0, depthBonus: 0, pocket: 0, cash: 0, cardsKept: [], cardsLost: [], gearLost: [], cleared: s.cleared };
  for (const c of s.cards) {
    if (c.gone) continue;
    const kept = out === 'extracted' || c.insured;
    if (c.loot) {
      const value = lootValue(c);
      st.loot.push({ name: lootDef(c.id).name, value, kept, insured: c.insured, broken: c.broken });
      if (kept) st.lootCash += value;
      else st.lostCash += value;
    } else if (c.origin === 'draft') {
      if (kept) {
        addToStash(m, c.id, c.up);
        st.cardsKept.push(c.id);
      } else st.cardsLost.push(c.id);
    } else if (c.origin === 'gear' && !kept) {
      const i = m.stash.findIndex((x) => x.uid === c.stashUid);
      if (i >= 0) m.stash.splice(i, 1);
      const j = m.loadout.indexOf(c.stashUid);
      if (j >= 0) m.loadout.splice(j, 1);
      st.gearLost.push(c.id);
    }
  }
  if (out === 'extracted') {
    st.depthBonus = s.tuning.depthBonus * s.cleared;
    st.pocket = s.pocket;
  }
  st.cash = st.lootCash + st.depthBonus + st.pocket;
  m.cash += st.cash;
  m.raidNum++;
  m.stats.raids++;
  if (out === 'extracted') m.stats.extracted++;
  else m.stats.caught++;
  m.stats.totalCash += st.cash;
  if (st.cash > m.stats.bestHaul) m.stats.bestHaul = st.cash;
  rollMarket(m);
  return st;
}

/** 读存档：形状不对就当没有 */
export function parseMeta(json: string | null): Meta | null {
  if (json === null) return null;
  try {
    const m = JSON.parse(json) as Meta;
    if (m === null || typeof m !== 'object' || m.version !== 1 || !Array.isArray(m.stash) || typeof m.cash !== 'number') return null;
    m.stash = m.stash.filter((c) => typeof c.id === 'string' && CARD_LIST.some((d) => d.id === c.id));
    m.loadout = m.loadout.filter((uid) => m.stash.some((c) => c.uid === uid));
    m.market = (m.market ?? []).filter((it) => CARD_LIST.some((d) => d.id === it.id));
    return m;
  } catch {
    return null;
  }
}

/** 一张仓库里的牌叫什么（强化过带 +） */
export function stashName(c: StashCard): string {
  return cardDef(c.id).name + (c.up ? '+' : '');
}

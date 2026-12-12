// i18n: strings
// 关卡表和调参：一趟最多 TIERS 层，每层三条路任选一条。数值是 tools/sim 跑出来的（docs/设计.md 里有验收表）。
import { CARD_LIST } from './cards';
import type { Rarity } from './cards';
import type { Rng } from './rng';
import { pickWeighted, rngNext } from './rng';

export type RoomType = 'patrol' | 'vault' | 'laser' | 'red' | 'vent' | 'escape';
export type DraftQuality = 'common' | 'good' | 'great';

export interface RoomSpec {
  type: RoomType;
  name: string;
  /** 要凑够的进度（奔逃时是步数） */
  need: number;
  /** 巡逻钟：几个回合之内做完；超时之后每回合警戒 +1 */
  clock: number;
  /** 每回合的噪音上限 */
  cap: number;
  /** 做完之后摆出来的战利品 */
  loot: readonly string[];
  draft: DraftQuality;
  /** 进门就加的警戒（红房） */
  enterHeat: number;
  /** 通风管：不用干活，警戒 -1，只有一次选牌 */
  rest: boolean;
}

export interface Tuning {
  /** 标准噪音上限 */
  cap: number;
  /** 警戒到这个数就被抓 */
  maxHeat: number;
  tiers: number;
  /** 奔逃要跑的步数 = escapeBase + escapePerRoom × 做完的房间数 */
  escapeBase: number;
  escapePerRoom: number;
  escapeClock: number;
  /** 撤离成功时每做完一间房的奖金 */
  depthBonus: number;
  /** 手脚快：巡逻钟每剩一回合，顺手摸走的现金 = speedCash × (层数 + 1)。现金不进牌库，被抓就没了 */
  speedCash: number;
  /** 各类房间每层要的进度 */
  need: Readonly<Record<'patrol' | 'vault' | 'laser' | 'red', readonly number[]>>;
  laserCap: number;
  /** 手热：本回合第 streak[i].from 张起，每张工具牌多 bonus 点进度（奔逃：步数）。越往后翻越值钱——也越容易爆 */
  streak: readonly { from: number; bonus: number }[];
  /** 消音手法给的上限 */
  muffleCap: number;
}

/** 本回合第 position 张工具牌的手热加成 */
export function streakBonus(position: number, tu: Tuning = TUNING): number {
  let b = 0;
  for (const st of tu.streak) if (position >= st.from) b = Math.max(b, st.bonus);
  return b;
}

export const TUNING: Tuning = {
  cap: 6,
  maxHeat: 5,
  tiers: 5,
  escapeBase: 12,
  escapePerRoom: 3,
  escapeClock: 3,
  depthBonus: 60,
  speedCash: 100,
  need: {
    patrol: [19, 22, 24, 27, 30],
    vault: [24, 28, 31, 35, 38],
    laser: [12, 13, 15, 16, 18],
    red: [0, 0, 44, 48, 53],
  },
  laserCap: 4,
  streak: [
    { from: 4, bonus: 1 },
    { from: 6, bonus: 2 },
  ],
  muffleCap: 3,
};

const LOOT_TABLE: Readonly<Record<'patrol' | 'vault' | 'laser' | 'red', readonly (readonly string[])[]>> = {
  patrol: [['silver', 'silver'], ['silver', 'silver'], ['silver', 'gold'], ['silver', 'gold'], ['gold', 'silver', 'silver']],
  vault: [['gold', 'silver'], ['gold', 'drive'], ['gold', 'gold', 'silver'], ['gold', 'gold', 'drive'], ['gold', 'gold', 'gold', 'drive']],
  laser: [['drive', 'silver'], ['drive', 'silver'], ['drive', 'drive'], ['drive', 'drive'], ['drive', 'drive', 'gold']],
  red: [[], [], ['redcore', 'drive'], ['redcore', 'gold', 'drive'], ['redcore', 'redcore', 'gold']],
};

const ROOM_NAMES: Readonly<Record<RoomType, readonly string[]>> = {
  patrol: ['外围巡逻哨', '员工通道', '监控室', '档案库', '警卫休息室'],
  vault: ['押运金车', '地下金库', '贵宾保管箱', '皇家金砖库', '主金库'],
  laser: ['激光走廊', '红外展厅', '感应回廊', '光栅机房', '镜面长廊'],
  red: ['', '', '红货中转站', '典狱长秘藏', '核心红房'],
  vent: ['通风管道', '通风管道', '通风管道', '通风管道', '通风管道'],
  escape: ['奔逃', '奔逃', '奔逃', '奔逃', '奔逃'],
};

function room(type: 'patrol' | 'vault' | 'laser' | 'red', tier: number, tu: Tuning): RoomSpec {
  return {
    type,
    name: ROOM_NAMES[type][tier] ?? type,
    need: tu.need[type][tier] ?? 0,
    clock: type === 'red' ? 3 : 2,
    cap: type === 'laser' ? tu.laserCap : tu.cap,
    loot: LOOT_TABLE[type][tier] ?? [],
    draft: type === 'red' ? 'great' : type === 'patrol' ? 'common' : 'good',
    enterHeat: type === 'red' ? 1 : 0,
    rest: false,
  };
}

function vent(tier: number, tu: Tuning): RoomSpec {
  return { type: 'vent', name: ROOM_NAMES.vent[tier] ?? '通风管道', need: 0, clock: 0, cap: tu.cap, loot: [], draft: 'common', enterHeat: 0, rest: true };
}

/** 这一层（0 起）的三条路：一条稳的、一条金库、一条特别的（激光 / 通风管 / 红房） */
export function rollRoutes(rng: Rng, tier: number, tu: Tuning = TUNING): RoomSpec[] {
  const coin = rngNext(rng) < 0.5;
  if (tier === 0) return [room('patrol', 0, tu), room('vault', 0, tu), room('laser', 0, tu)];
  if (tier === 1) return [room(coin ? 'patrol' : 'laser', 1, tu), room('vault', 1, tu), vent(1, tu)];
  if (tier >= tu.tiers - 1) return [room(coin ? 'patrol' : 'laser', tier, tu), room('vault', tier, tu), room('red', tier, tu)];
  const special = rngNext(rng) < 0.5 ? room('red', tier, tu) : vent(tier, tu);
  return [room(coin ? 'patrol' : 'laser', tier, tu), room('vault', tier, tu), special];
}

export function escapeSpec(cleared: number, tu: Tuning = TUNING): RoomSpec {
  return { type: 'escape', name: '奔逃', need: tu.escapeBase + tu.escapePerRoom * cleared, clock: tu.escapeClock, cap: tu.cap, loot: [], draft: 'common', enterHeat: 0, rest: false };
}

const DRAFT_WEIGHTS: Readonly<Record<DraftQuality, readonly [number, number, number]>> = {
  common: [72, 25, 3],
  good: [48, 42, 10],
  great: [18, 52, 30],
};
const RARITIES: readonly Rarity[] = ['common', 'rare', 'mythic'];

/** 三选一：三张不重样的牌 */
export function rollDraft(rng: Rng, quality: DraftQuality, count = 3): string[] {
  const out: string[] = [];
  for (let guard = 0; out.length < count && guard < 200; guard++) {
    const rarity = RARITIES[pickWeighted(rng, DRAFT_WEIGHTS[quality])]!;
    const pool = CARD_LIST.filter((c) => c.rarity === rarity && !out.includes(c.id));
    if (pool.length === 0) continue;
    out.push(pool[Math.floor(rngNext(rng) * pool.length)]!.id);
  }
  return out;
}

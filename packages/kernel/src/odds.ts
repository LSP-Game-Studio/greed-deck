// 爆牌的概率：钩子要"看得见"，这里算出来的数就是界面上显示的数。
//   nextBustChance  下一张翻出来就爆的概率（精确：数牌库里哪些牌会让噪音过线）
//   bustWithin      一摞牌洗匀后连翻 k 张，中途爆掉的概率（蒙特卡洛，固定种子：同一副牌永远是同一个数；最近 64 个答案记着，同样的问题不重算）
//   previewTake     拿下这件战利品之后，"连翻 k 张的爆牌率"从多少变成多少
import { cardDef, lootDef, statsOf } from './cards';
import { cardOf, capNow } from './raid';
import type { CardInst, RaidState } from './raid';
import { createRng, rngInt } from './rng';

/** 只和噪音有关的那几样：模拟连翻时用 */
export interface FlipSpec {
  loot: boolean;
  noise: number;
  capAdd: number;
  silence: boolean;
}

export function flipSpecOf(c: Pick<CardInst, 'id' | 'loot' | 'up'>): FlipSpec {
  if (c.loot) return { loot: true, noise: lootDef(c.id).noise, capAdd: 0, silence: false };
  const st = statsOf(cardDef(c.id), c.up);
  let capAdd = 0;
  let silence = false;
  for (const f of st.fx) {
    if (f.t === 'cap') capAdd += f.add;
    else if (f.t === 'silenceNextLoot') silence = true;
  }
  return { loot: false, noise: st.noise, capAdd, silence };
}

/** 下一张翻出来就爆的概率。牌库顶亮着就是 0 或 1 */
export function nextBustChance(s: RaidState): number {
  if (s.room === null || (s.phase !== 'room' && s.phase !== 'escape')) return 0;
  const pile = s.draw.length > 0 ? s.draw : s.discard;
  if (pile.length === 0) return 0;
  const cap = capNow(s);
  const t = s.turn;
  const busts = (uid: number): boolean => {
    const f = flipSpecOf(cardOf(s, uid));
    if (f.loot) return t.noise + (t.silenceNextLoot ? 0 : f.noise) > cap;
    return Math.max(0, t.noise + f.noise) > cap + f.capAdd;
  };
  if (s.draw.length > 0 && s.revealed > 0) return busts(s.draw[s.draw.length - 1]!) ? 1 : 0;
  let n = 0;
  for (const uid of pile) if (busts(uid)) n++;
  return n / pile.length;
}

/** bustWithin 记住的结果：键是牌的顺序和每张的规格（顺序也算：同一副牌换了顺序，固定种子抽出来的数不一样）加上参数 */
const BUST_MEMO = new Map<string, number>();
const BUST_MEMO_MAX = 64;

/**
 * 一摞牌洗匀后连翻 k 张，中途爆掉的概率。
 * 界面每刷新一次就要问一遍（战利品那一页一件要问两遍），牌没变时答案也不变：同样的输入直接给记住的数，和重算的一模一样
 */
export function bustWithin(deck: readonly FlipSpec[], k: number, cap: number, samples = 4000, seed = 20261201): number {
  const n = deck.length;
  if (n === 0 || k <= 0) return 0;
  let key = `${k}|${cap}|${samples}|${seed}|`;
  for (const f of deck) key += `${f.loot ? 1 : 0},${f.noise},${f.capAdd},${f.silence ? 1 : 0};`;
  const hit = BUST_MEMO.get(key);
  if (hit !== undefined) return hit;
  const p = simulateBust(deck, k, cap, samples, seed);
  if (BUST_MEMO.size >= BUST_MEMO_MAX) BUST_MEMO.delete(BUST_MEMO.keys().next().value!);
  BUST_MEMO.set(key, p);
  return p;
}

function simulateBust(deck: readonly FlipSpec[], k: number, cap: number, samples: number, seed: number): number {
  const n = deck.length;
  const rng = createRng(seed);
  const idx = new Int32Array(n);
  let busts = 0;
  const flips = Math.min(k, n);
  for (let sIdx = 0; sIdx < samples; sIdx++) {
    for (let i = 0; i < n; i++) idx[i] = i;
    let noise = 0;
    let capBonus = 0;
    let silence = false;
    for (let i = 0; i < flips; i++) {
      // 部分洗牌：只洗要翻的那几张
      const j = i + rngInt(rng, n - i);
      const tmp = idx[i]!;
      idx[i] = idx[j]!;
      idx[j] = tmp;
      const f = deck[idx[i]!]!;
      if (f.loot) {
        if (!silence) noise += f.noise;
        silence = false;
      } else {
        noise = Math.max(0, noise + f.noise);
        capBonus += f.capAdd;
        if (f.silence) silence = true;
      }
      if (noise > cap + capBonus) {
        busts++;
        break;
      }
    }
  }
  return busts / samples;
}

/** 这一趟现在整副牌（一次性的用掉了也不算）的噪音规格 */
export function deckSpecs(s: RaidState): FlipSpec[] {
  return s.cards.filter((c) => !c.gone && !s.exhausted.includes(c.uid)).map(flipSpecOf);
}

/** 界面用的标准读数：整副牌洗匀后连翻 k 张的爆牌率（缺省 k = 4，标准上限） */
export function deckBustRate(s: RaidState, k = 4, extra: readonly string[] = [], samples = 4000): number {
  const deck = deckSpecs(s);
  for (const id of extra) deck.push(flipSpecOf({ id, loot: true, up: false }));
  return bustWithin(deck, k, s.tuning.cap, samples);
}

/** 拿下这件战利品，连翻 k 张的爆牌率从多少变成多少 */
export function previewTake(s: RaidState, lootId: string, k = 4): { before: number; after: number } {
  return { before: deckBustRate(s, k), after: deckBustRate(s, k, [lootId]) };
}

// 可播种的随机数（mulberry32）。状态就是一个 32 位整数，放在对局状态里：同一个种子、同一串操作 → 同一局。

export interface Rng {
  s: number;
}

export function createRng(seed: number): Rng {
  return { s: seed >>> 0 || 0x9e3779b9 };
}

/** [0, 1) */
export function rngNext(r: Rng): number {
  r.s = (r.s + 0x6d2b79f5) >>> 0;
  let t = r.s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** [0, n) 的整数 */
export function rngInt(r: Rng, n: number): number {
  return Math.floor(rngNext(r) * n);
}

export function shuffleInPlace<T>(r: Rng, a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = rngInt(r, i + 1);
    const t = a[i]!;
    a[i] = a[j]!;
    a[j] = t;
  }
  return a;
}

export function pickOne<T>(r: Rng, a: readonly T[]): T {
  return a[rngInt(r, a.length)]!;
}

/** 按权重抽一个下标 */
export function pickWeighted(r: Rng, weights: readonly number[]): number {
  let total = 0;
  for (const w of weights) total += w;
  let x = rngNext(r) * total;
  for (let i = 0; i < weights.length; i++) {
    x -= weights[i]!;
    if (x < 0) return i;
  }
  return weights.length - 1;
}

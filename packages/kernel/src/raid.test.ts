import { describe, expect, it } from 'vitest';
import {
  TUNING,
  abortRoom,
  bagLoot,
  bank,
  canDrop,
  canExtract,
  capNow,
  cardOf,
  chooseRoute,
  createMeta,
  createRaid,
  deckBustRate,
  draftCard,
  dropLast,
  extract,
  flip,
  lootValue,
  nextBustChance,
  previewTake,
  proceed,
  resolvePending,
  settleRaid,
  skipLoot,
  startRaid,
  takeLoot,
  toggleInsure,
  useGadget,
} from './index';
import type { RaidEvent, RaidState } from './index';

/** 把牌库摆成指定的顺序（第一个在最上面）；没点到的牌压在下面 */
function stack(s: RaidState, ...ids: string[]): void {
  const pool = [...s.draw];
  const top: number[] = [];
  for (const id of ids) {
    const i = pool.findIndex((u) => cardOf(s, u).id === id);
    if (i < 0) throw new Error(`牌库里没有 ${id}`);
    top.push(pool.splice(i, 1)[0]!);
  }
  s.draw = [...pool, ...top.reverse()];
}

function enter(seed = 7, route = 0): RaidState {
  const s = createRaid({ seed });
  chooseRoute(s, route);
  return s;
}

const has = (ev: RaidEvent[], t: RaidEvent['t']): boolean => ev.some((e) => e.t === t);

describe('开局', () => {
  it('班底 10 张 + 带进来的装备牌，三条路', () => {
    const s = createRaid({ seed: 1, gear: [{ id: 'hydraulic', up: false, stashUid: 9 }] });
    expect(s.cards).toHaveLength(11);
    expect(s.cards.filter((c) => c.origin === 'gear')).toHaveLength(1);
    expect(s.routes).toHaveLength(3);
    expect(s.phase).toBe('route');
    expect(canExtract(s)).toBe(false);
  });

  it('同一个种子、同一串操作 → 同一局', () => {
    const play = (): RaidState => {
      const s = enter(42, 1);
      for (let i = 0; i < 4; i++) flip(s);
      if (s.phase === 'room' && s.row.length > 0) bank(s);
      return s;
    };
    expect(JSON.stringify(play())).toBe(JSON.stringify(play()));
  });
});

describe('翻牌', () => {
  it('噪音和进度照牌面加；第 4 张起手热 +1', () => {
    const s = enter();
    stack(s, 'crowbar', 'stethoscope', 'crowbar', 'crowbar', 'stethoscope');
    flip(s);
    expect(s.turn.noise).toBe(1);
    expect(s.turn.gain).toBe(2);
    flip(s);
    flip(s);
    expect(s.turn.gain).toBe(5);
    const ev = flip(s); // 第 4 张：撬棍 2 + 手热 1
    expect(ev.find((e) => e.t === 'flip')).toMatchObject({ gain: 3, position: 4 });
    expect(s.turn.noise).toBe(3);
  });

  it('噪音过线 = 爆牌：这回合白干，不直接加警戒，回合照算', () => {
    const s = enter();
    stack(s, 'drill', 'drill', 'crowbar');
    flip(s);
    flip(s);
    expect(s.turn.noise).toBe(6);
    expect(nextBustChance(s)).toBeGreaterThan(0);
    const ev = flip(s);
    expect(has(ev, 'bust')).toBe(true);
    expect(s.room!.progress).toBe(0);
    expect(s.room!.turns).toBe(1);
    expect(s.heat).toBe(0);
    expect(s.row).toHaveLength(0);
  });

  it('巡逻钟走完还没做完：每回合警戒 +1', () => {
    const s = enter();
    const clock = s.room!.spec.clock;
    for (let i = 0; i < clock - 1; i++) bank(s);
    expect(s.heat).toBe(0);
    const ev = bank(s);
    expect(ev.find((e) => e.t === 'heat')).toMatchObject({ delta: 1, why: 'overtime' });
    bank(s);
    expect(s.heat).toBe(2);
  });

  it('警戒到顶就被抓', () => {
    const s = enter();
    s.heat = TUNING.maxHeat - 1;
    s.room!.turns = s.room!.spec.clock;
    const ev = bank(s);
    expect(has(ev, 'caught')).toBe(true);
    expect(s.phase).toBe('done');
    expect(s.outcome).toBe('caught');
  });

  it('进度够了自动收手、进分赃；钟还剩回合就顺手摸现金', () => {
    const s = enter();
    s.room!.progress = s.room!.spec.need - 2;
    stack(s, 'crowbar');
    const ev = flip(s);
    expect(ev.find((e) => e.t === 'cleared')).toMatchObject({ spare: s.tuning.tiers > 0 ? 1 : 0 });
    expect(s.phase).toBe('loot');
    expect(s.cleared).toBe(1);
    expect(s.pocket).toBe(TUNING.speedCash);
    expect(s.offer!.items.length).toBeGreaterThan(0);
  });

  it('连携：快手按之前翻出的撬类牌加进度', () => {
    const s = enter();
    stack(s, 'crowbar', 'crowbar', 'quickhands');
    flip(s);
    flip(s);
    const ev = flip(s);
    expect(ev.find((e) => e.t === 'flip')).toMatchObject({ gain: 3 });
  });
});

describe('手法', () => {
  it('窥视亮出牌库顶，爆不爆变成确定的', () => {
    const s = enter();
    stack(s, 'drill', 'drill', 'crowbar');
    flip(s);
    flip(s);
    const ev = useGadget(s, 'peek');
    expect(has(ev, 'peek')).toBe(true);
    expect(nextBustChance(s)).toBe(1);
  });

  it('压底把牌库顶压到最下面', () => {
    const s = enter();
    stack(s, 'drill');
    const top = s.draw[s.draw.length - 1]!;
    useGadget(s, 'bury');
    expect(s.draw[0]).toBe(top);
    expect(s.gadgets.bury).toBe(0);
  });

  it('消音抬高这一回合的上限', () => {
    const s = enter();
    const before = capNow(s);
    useGadget(s, 'muffle');
    expect(capNow(s)).toBe(before + TUNING.muffleCap);
    bank(s);
    expect(capNow(s)).toBe(before);
  });
});

function clearRoom(s: RaidState): void {
  s.room!.progress = s.room!.spec.need;
  bank(s);
}

describe('分赃', () => {
  it('拿了就进牌库，爆牌率看得见地涨', () => {
    const s = enter();
    clearRoom(s);
    const gold = s.offer!.items.findIndex((it) => it.id === 'gold');
    const idx = gold >= 0 ? gold : 0;
    const pv = previewTake(s, s.offer!.items[idx]!.id, 5);
    expect(pv.after).toBeGreaterThan(pv.before + 0.03);
    const before = deckBustRate(s, 5);
    takeLoot(s, idx);
    expect(bagLoot(s)).toHaveLength(1);
    expect(deckBustRate(s, 5)).toBeGreaterThan(before);
    expect(() => takeLoot(s, idx)).toThrow();
  });

  it('三选一只能选一次；之后选路，做完一间才能撤', () => {
    const s = enter();
    clearRoom(s);
    draftCard(s, 0);
    expect(() => draftCard(s, 1)).toThrow();
    skipLoot(s, 0);
    proceed(s);
    expect(s.phase).toBe('route');
    expect(s.tier).toBe(1);
    expect(canExtract(s)).toBe(true);
  });

  it('保险箱只有一格', () => {
    const s = enter();
    clearRoom(s);
    const a = cardOf(s, takeLoot(s, 0).find((e) => e.t === 'take')!.uid as number);
    const b = cardOf(s, takeLoot(s, 1).find((e) => e.t === 'take')!.uid as number);
    toggleInsure(s, a.uid);
    expect(a.insured).toBe(true);
    expect(() => toggleInsure(s, b.uid)).toThrow();
    toggleInsure(s, a.uid);
    toggleInsure(s, b.uid);
    expect(b.insured).toBe(true);
  });
});

/** 拿下第一间房的全部战利品然后叫撤离 */
function toEscape(seed = 7): RaidState {
  const s = enter(seed, 1);
  clearRoom(s);
  s.offer!.items.forEach((_, i) => takeLoot(s, i));
  proceed(s);
  extract(s);
  return s;
}

describe('奔逃', () => {
  it('每张工具牌一步，战利品只出声；跑够步数就撤出去', () => {
    const s = toEscape();
    expect(s.phase).toBe('escape');
    expect(s.room!.spec.need).toBe(TUNING.escapeBase + TUNING.escapePerRoom);
    stack(s, 'crowbar', 'gold');
    flip(s);
    expect(s.turn.gain).toBe(1);
    flip(s);
    expect(s.turn.gain).toBe(1);
    expect(s.turn.noise).toBe(4);
    s.room!.progress = s.room!.spec.need - 1;
    const ev = bank(s);
    expect(has(ev, 'extracted')).toBe(true);
    expect(s.outcome).toBe('extracted');
  });

  it('刚翻出的战利品可以当场丢掉：噪音抹掉、东西没了', () => {
    const s = toEscape();
    stack(s, 'gold');
    flip(s);
    expect(canDrop(s)).toBe(true);
    const ev = dropLast(s);
    expect(ev[0]).toMatchObject({ t: 'drop' });
    expect(s.turn.noise).toBe(0);
    expect(bagLoot(s).some((c) => c.id === 'gold')).toBe(false);
  });

  it('翻出战利品爆了：丢掉就不算爆，认了就白干', () => {
    const s = toEscape();
    stack(s, 'drill', 'crowbar', 'gold');
    flip(s);
    flip(s);
    const ev = flip(s);
    expect(ev.find((e) => e.t === 'pending')).toBeDefined();
    expect(s.pending).toMatchObject({ t: 'bustDrop' });
    const s2 = structuredClone(s);
    resolvePending(s, s.pending!.t === 'bustDrop' ? s.pending!.uid : null);
    expect(s.turn.gain).toBe(2);
    expect(s.row).toHaveLength(2);
    const ev2 = resolvePending(s2, null);
    expect(has(ev2, 'bust')).toBe(true);
    expect(s2.room!.progress).toBe(0);
  });

  it('房间里两回合之间可以放弃，直接跑', () => {
    const s = enter();
    clearRoom(s);
    proceed(s);
    chooseRoute(s, 0);
    if (s.phase === 'loot') return; // 抽到通风管就不测了
    abortRoom(s);
    expect(s.phase).toBe('escape');
  });
});

describe('牌的效果', () => {
  it('易碎的硬盘：爆牌时在场 → 售价减半', () => {
    const s = createRaid({ seed: 3 });
    chooseRoute(s, 2); // 激光走廊：有硬盘
    clearRoom(s);
    const i = s.offer!.items.findIndex((it) => it.id === 'drive');
    const drive = cardOf(s, takeLoot(s, i).find((e) => e.t === 'take')!.uid as number);
    const full = lootValue(drive);
    proceed(s);
    chooseRoute(s, 1);
    stack(s, 'drive', 'drill', 'drill');
    flip(s);
    flip(s);
    const ev = flip(s);
    expect(ev.find((e) => e.t === 'bust')).toMatchObject({ broke: [drive.uid] });
    expect(lootValue(drive)).toBe(Math.round(full / 2));
  });

  it('抛砖引玉：销毁一件翻出的战利品换进度', () => {
    const s = createRaid({ seed: 5, gear: [{ id: 'brickbait', up: false, stashUid: 1 }] });
    chooseRoute(s, 1);
    clearRoom(s);
    takeLoot(s, 0);
    proceed(s);
    chooseRoute(s, 1);
    if (s.phase !== 'room') return;
    stack(s, 'gold', 'brickbait');
    flip(s);
    expect(s.turn.noise).toBe(3);
    flip(s);
    expect(s.pending).toMatchObject({ t: 'sacrifice' });
    const uid = (s.pending as { options: number[] }).options[0]!;
    resolvePending(s, uid);
    expect(s.turn.noise).toBe(0);
    expect(s.turn.gain).toBe(6);
    expect(cardOf(s, uid).gone).toBe(true);
  });
});

describe('结算', () => {
  it('撤出去：战利品换钱、新牌入库、装备牌还在', () => {
    const m = createMeta(11);
    const cash0 = m.cash;
    const s = startRaid(m);
    chooseRoute(s, 1);
    clearRoom(s);
    takeLoot(s, 0);
    draftCard(s, 0);
    proceed(s);
    extract(s);
    s.room!.progress = s.room!.spec.need;
    bank(s);
    const st = settleRaid(m, s);
    expect(st.outcome).toBe('extracted');
    expect(st.lootCash).toBeGreaterThan(0);
    expect(m.cash).toBe(cash0 + st.cash);
    expect(st.cardsKept).toHaveLength(1);
    expect(m.stash).toHaveLength(2);
    expect(m.raidNum).toBe(2);
  });

  it('被抓：没上保险的全没收，连带进去的装备牌', () => {
    const m = createMeta(12);
    const s = startRaid(m);
    chooseRoute(s, 1);
    clearRoom(s);
    const a = takeLoot(s, 0).find((e) => e.t === 'take')!.uid as number;
    takeLoot(s, 1);
    draftCard(s, 0);
    toggleInsure(s, a);
    proceed(s);
    extract(s);
    s.heat = TUNING.maxHeat - 1;
    s.room!.turns = s.room!.spec.clock;
    bank(s);
    expect(s.outcome).toBe('caught');
    const st = settleRaid(m, s);
    expect(st.loot.filter((l) => l.kept)).toHaveLength(1);
    expect(st.lostCash).toBeGreaterThan(0);
    expect(st.gearLost).toEqual(['hydraulic']);
    expect(st.cardsLost).toHaveLength(1);
    expect(m.stash).toHaveLength(0);
    expect(m.loadout).toHaveLength(0);
  });
});

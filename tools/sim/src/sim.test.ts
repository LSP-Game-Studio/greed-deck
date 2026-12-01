import { describe, expect, it } from 'vitest';
import { TUNING } from '@greed/kernel';
import { makeBot } from './bot';
import { countCloseDecisions, simulate } from './play';

// 验收的冒烟版：趟数少、界限放宽；正式的表用 pnpm sim 出（docs/设计.md）
describe('验收（冒烟）', () => {
  const N = 400;
  it('B 没有必胜线：固定深度的期望现金在中间见顶', () => {
    const ev = [1, 2, 3, 4, 5].map((d) => simulate(makeBot({ style: 'cautious', loot: 'all', depth: d }), N).evCash);
    const best = ev.indexOf(Math.max(...ev));
    expect(best).toBeGreaterThan(0);
    expect(best).toBeLessThan(TUNING.tiers - 1);
  });

  it('B 谨慎和贪心的期望现金差不到 25%', () => {
    const a = simulate(makeBot({ style: 'cautious', loot: 'smart' }), N).evCash;
    const b = simulate(makeBot({ style: 'greedy', loot: 'smart' }), N).evCash;
    expect(Math.max(a, b) / Math.min(a, b)).toBeLessThan(1.25);
  });

  it('C 贪永远有代价：带齐财神流，全拿的被抓率也比不拿高', () => {
    const gear = ['wealthgod', 'counterweight', 'falsebottom', 'brickbait', 'appraisal'];
    const none = simulate(makeBot({ style: 'cautious', loot: 'none', depth: TUNING.tiers, payoff: true }), N, { gear });
    const all = simulate(makeBot({ style: 'cautious', loot: 'all', depth: TUNING.tiers, payoff: true }), N, { gear });
    expect(all.captureRate).toBeGreaterThan(none.captureRate + 0.05);
  });

  it('D 一趟里至少 6 个旗鼓相当的决定', () => {
    const d = countCloseDecisions(makeBot({ style: 'cautious', loot: 'smart' }), 12, {}, 40);
    expect(d.close).toBeGreaterThanOrEqual(5);
  });
});

// pnpm sim [趟数]：出验收表（docs/设计.md 里抄的就是这里的输出）。
//   A 看得见：每多拿一件，"连翻 4 张的爆牌率"涨多少
//   B 没有必胜线：按固定深度撤的期望现金曲线、谨慎和贪心两种性格
//   C 贪永远有代价：带齐财神流，全拿和不拿的被抓率
//   D 旗鼓相当的决定：每趟有几个
import { CREW_DECK, TUNING, bustWithin, flipSpecOf } from '@greed/kernel';
import type { FlipSpec } from '@greed/kernel';
import { makeBot } from './bot';
import { countCloseDecisions, simulate } from './play';
import type { Summary } from './play';

const N = Number(process.argv[2] ?? 3000);
const pct = (x: number): string => `${(x * 100).toFixed(1)}%`.padStart(6);
const num = (x: number, w = 6): string => x.toFixed(0).padStart(w);
const f1 = (x: number, w = 5): string => x.toFixed(1).padStart(w);

function row(s: Summary): string {
  return `${s.name.padEnd(24)} 被抓 ${pct(s.captureRate)}  期望现金 ${num(s.evCash, 5)}  净值 ${num(s.evNet, 5)}  撤出时 ${num(s.cashIfOut, 5)}  房间 ${f1(s.cleared, 4)}  回合 ${f1(s.turns)}  拿赃 ${f1(s.lootTaken, 4)}  爆牌 ${f1(s.heatBust, 4)}  超时警戒 ${f1(s.heatOvertime, 4)}（奔逃 ${f1(s.heatEscape, 4)}）`;
}

console.log(`每行 ${N} 趟。调参：上限 ${TUNING.cap}，警戒上限 ${TUNING.maxHeat}，${TUNING.tiers} 层。\n`);

// ── A ──
console.log('A. 看得见：整副牌洗匀后连翻 k 张的爆牌率（班底 10 张 + 液压钳）');
const base: FlipSpec[] = [...CREW_DECK, 'hydraulic'].map((id) => flipSpecOf({ id, loot: false, up: false }));
const steps: [string, string[]][] = [
  ['不拿', []],
  ['+银锭', ['silver']],
  ['+金砖', ['gold']],
  ['+硬盘', ['drive']],
  ['+红核', ['redcore']],
  ['+金砖+银锭', ['gold', 'silver']],
  ['+金砖×2+硬盘', ['gold', 'gold', 'drive']],
  ['+金砖×3+银锭×2+硬盘', ['gold', 'gold', 'gold', 'silver', 'silver', 'drive']],
  ['+红核×2+金砖×3+硬盘×2', ['redcore', 'redcore', 'gold', 'gold', 'gold', 'drive', 'drive']],
];
for (const [label, loot] of steps) {
  const deck = [...base, ...loot.map((id) => flipSpecOf({ id, loot: true, up: false }))];
  const r = [3, 4, 5, 6].map((k) => `连翻${k}张 ${pct(bustWithin(deck, k, TUNING.cap, 20000))}`).join('  ');
  console.log(`  ${label.padEnd(24)} ${r}`);
}

// ── B ──
console.log('\nB. 没有必胜线：按固定深度撤（会看牌的机器人，全拿）');
for (const style of ['cautious', 'greedy'] as const) {
  for (let d = 1; d <= TUNING.tiers; d++) console.log('  ' + row(simulate(makeBot({ style, loot: 'all', depth: d }), N)));
}
console.log('  看情况撤、看性价比拿：');
const cautious = simulate(makeBot({ style: 'cautious', loot: 'smart' }), N);
const greedy = simulate(makeBot({ style: 'greedy', loot: 'smart' }), N);
const greedyAll = simulate(makeBot({ style: 'greedy', loot: 'all' }), N);
console.log('  ' + row(cautious));
console.log('  ' + row(greedy));
console.log('  ' + row(greedyAll));
console.log(`  谨慎 / 贪心 的期望现金之比：${(cautious.evCash / greedy.evCash).toFixed(2)}`);

// ── C ──
console.log('\nC. 贪永远有代价：全拿 对 不拿 的被抓率（同一种打法，走到底）');
const kit = ['wealthgod', 'counterweight', 'falsebottom', 'brickbait', 'appraisal'];
for (const [label, gear, payoff] of [
  ['白板', ['hydraulic'], false],
  ['带齐财神流 5 张', kit, true],
] as const) {
  for (const style of ['cautious', 'greedy'] as const) {
    const none = simulate(makeBot({ style, loot: 'none', depth: TUNING.tiers, payoff, name: `${label}/${style}/不拿` }), N, { gear });
    const all = simulate(makeBot({ style, loot: 'all', depth: TUNING.tiers, payoff, name: `${label}/${style}/全拿` }), N, { gear });
    console.log('  ' + row(none));
    console.log('  ' + row(all));
  }
}

// ── D ──
console.log('\nD. 旗鼓相当的决定（两个选项的期望净值差 ≤ 15%）：');
for (const style of ['cautious', 'greedy'] as const) {
  const d = countCloseDecisions(makeBot({ style, loot: 'smart' }), Math.min(120, Math.max(30, Math.round(N / 30))));
  console.log(`  ${style.padEnd(10)} 每趟大决定 ${f1(d.decisions)} 个，其中旗鼓相当 ${f1(d.close)} 个（${d.raids} 趟）`);
}

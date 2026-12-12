// i18n: strings
// 画面基调：深夜的金库——一张铺着蓝图的作业台，头顶一盏灯；警戒越高，红灯越亮。
// 所有"什么东西是什么颜色"的决定都在这一个文件里：牌面的配色（sRGB 十六进制，画贴图用）、界面的配色（线性 rgba）、字体。
import { hex } from '@dream/ui';
import type { Font, Rgba } from '@dream/ui';
import type { ToolKind } from '@greed/kernel';

export const FONT_FAMILY = '"Microsoft YaHei UI", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';

export function font(size: number, weight = 400): Font {
  return { family: FONT_FAMILY, size, weight };
}

/** 牌面：各类牌的主色 / 深色（十六进制，2D 画布用） */
export const KIND_HEX: Readonly<Record<ToolKind | 'loot', { main: string; dark: string; ink: string; glyph: string }>> = {
  pick: { main: '#3FA7C9', dark: '#123847', ink: '#E9F6FB', glyph: '撬' },
  drill: { main: '#E0792E', dark: '#4A2410', ink: '#FFF1E4', glyph: '钻' },
  hack: { main: '#8E6BE0', dark: '#2A1D4D', ink: '#F0EAFF', glyph: '黑' },
  move: { main: '#4FB36B', dark: '#143A20', ink: '#E8F8EC', glyph: '身' },
  payoff: { main: '#E3B341', dark: '#4A3508', ink: '#FFF6DC', glyph: '财' },
  loot: { main: '#C9342F', dark: '#2A0E0D', ink: '#FFE9E6', glyph: '赃' },
};

/** 战利品牌面：底色、字 */
export const LOOT_HEX: Readonly<Record<string, { a: string; b: string; ink: string; glyph: string }>> = {
  silver: { a: '#C9D2DA', b: '#7E8A96', ink: '#1B2630', glyph: '银' },
  gold: { a: '#F2C94C', b: '#A8771A', ink: '#3A2503', glyph: '金' },
  drive: { a: '#5AD1E6', b: '#1F6E86', ink: '#04222B', glyph: '盘' },
  redcore: { a: '#FF6B5A', b: '#8F1410', ink: '#2B0403', glyph: '核' },
};

export const C = {
  bg: hex('#0B0F16'),
  panel: hex('#101722', 0.9),
  panelSolid: hex('#101722'),
  panelLight: hex('#182233', 0.94),
  edge: hex('#2B3A52'),
  edgeBright: hex('#4D6890'),
  ink: hex('#E8EEF7'),
  inkSoft: hex('#9FB0C8'),
  inkDim: hex('#637591'),
  gold: hex('#F2C94C'),
  goldDark: hex('#8A6A14'),
  goldInk: hex('#2B1F03'),
  red: hex('#FF5A4D'),
  redDark: hex('#6E1712'),
  redDeep: hex('#3A0B09'),
  green: hex('#59D68A'),
  greenDark: hex('#12512E'),
  cyan: hex('#5AD1E6'),
  orange: hex('#FF9A3D'),
  violet: hex('#A78BFA'),
  button: hex('#1E2B40'),
  buttonHover: hex('#2A3C59'),
  buttonPress: hex('#152033'),
  disabled: hex('#141B27', 0.9),
  disabledInk: hex('#4B5B73'),
  shade: hex('#05080D', 0.72),
  clear: [0, 0, 0, 0],
  white: hex('#FFFFFF'),
} satisfies Record<string, Rgba>;

export const KIND_UI: Readonly<Record<ToolKind | 'loot', Rgba>> = {
  pick: hex('#3FA7C9'),
  drill: hex('#E0792E'),
  hack: hex('#8E6BE0'),
  move: hex('#4FB36B'),
  payoff: hex('#E3B341'),
  loot: hex('#C9342F'),
};

export const LOOT_UI: Readonly<Record<string, Rgba>> = {
  silver: hex('#C9D2DA'),
  gold: hex('#F2C94C'),
  drive: hex('#5AD1E6'),
  redcore: hex('#FF6B5A'),
};

/** 爆牌率的颜色：越高越红 */
export function riskColor(p: number): Rgba {
  if (p <= 0.001) return C.green;
  if (p < 0.2) return C.cyan;
  if (p < 0.4) return C.gold;
  if (p < 0.6) return C.orange;
  return C.red;
}

export function pct(p: number): string {
  return `${Math.round(p * 100)}%`;
}

export function money(v: number): string {
  return `$${Math.round(v).toLocaleString('en-US')}`;
}

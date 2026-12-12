// i18n: strings
// 牌的定义：工具牌（撬 / 钻 / 黑 / 身法 / 财神）和战利品。
// 每张牌只有三样数：噪音、进度、奔逃时额外的步数，加一串声明式的效果（Fx）。效果怎么结算在 raid.ts 的 resolveFlip 里。
// 文案由 describe() 从数值生成：数值改了字跟着改，调参不用改两处。
import { t } from '@dream/i18n';

export type ToolKind = 'pick' | 'drill' | 'hack' | 'move' | 'payoff';
export type Rarity = 'starter' | 'common' | 'rare' | 'mythic';

export type Fx =
  /** 本回合之前每翻出过一张同类牌，进度 +per */
  | { t: 'chain'; kind: ToolKind; per: number }
  /** 上一张是这一类牌：进度 +bonus */
  | { t: 'afterKind'; kind: ToolKind; bonus: number }
  /** 是本回合的第 n 张或更后：进度 +bonus */
  | { t: 'nth'; n: number; bonus: number }
  /** 本回合噪音上限 +add */
  | { t: 'cap'; add: number }
  /** 亮出牌库顶的一张 */
  | { t: 'peek' }
  /** 进度 + 本回合当前噪音 × mul（算上自己的噪音） */
  | { t: 'noiseScale'; mul: number }
  /** 本回合已翻出的每张战利品：进度 +bonus */
  | { t: 'perLoot'; bonus: number }
  /** 本回合下一张翻出的战利品噪音为 0 */
  | { t: 'silenceNextLoot' }
  /** 上一张是战利品：那一件本局售价 +pct% */
  | { t: 'appraise'; pct: number }
  /** 翻出后本回合噪音不超过 max：进度 +bonus */
  | { t: 'quiet'; max: number; bonus: number }
  /** 本回合爆牌也不丢进度 */
  | { t: 'bustShield' }
  /** 可以销毁本回合翻出的一张战利品：抹掉它的噪音，进度 +bonus */
  | { t: 'sacrifice'; bonus: number }
  /** 收手时本回合噪音不超过 max：警戒 -1 */
  | { t: 'cool'; max: number };

export interface CardStats {
  noise: number;
  progress: number;
  /** 奔逃时在"每张工具牌 1 步"之外多走的步数 */
  dist: number;
  fx: readonly Fx[];
}

export interface CardDef {
  id: string;
  name: string;
  kind: ToolKind;
  rarity: Rarity;
  /** 黑市价 */
  price: number;
  /** 一次性：翻出后本局不再回牌库 */
  exhaust: boolean;
  base: CardStats;
  /** 强化后的数 */
  up: CardStats;
}

export interface LootDef {
  id: string;
  name: string;
  noise: number;
  value: number;
  /** 易碎：爆牌时它在翻开的那一排里 → 售价减半（只碎一次） */
  fragile: boolean;
}

export const KIND_NAME: Readonly<Record<ToolKind, string>> = { pick: '撬', drill: '钻', hack: '黑', move: '身法', payoff: '财神' };

function s(noise: number, progress: number, dist = 0, fx: readonly Fx[] = []): CardStats {
  return { noise, progress, dist, fx };
}

function def(id: string, name: string, kind: ToolKind, rarity: Rarity, base: CardStats, up: CardStats, exhaust = false): CardDef {
  const price = rarity === 'mythic' ? 900 : rarity === 'rare' ? 450 : rarity === 'common' ? 220 : 0;
  return { id, name, kind, rarity, price, exhaust, base, up };
}

const LIST: readonly CardDef[] = [
  // ── 班底（固定的 10 张起手牌）──
  def('crowbar', '撬棍', 'pick', 'starter', s(1, 2), s(1, 3)),
  def('stethoscope', '听诊器', 'pick', 'starter', s(0, 1), s(0, 2)),
  def('drill', '电钻', 'drill', 'starter', s(3, 5), s(3, 7)),
  def('muffler', '消音布', 'move', 'starter', s(-1, 0, 1), s(-2, 0, 1)),
  def('lookout', '望风', 'hack', 'starter', s(0, 1, 0, [{ t: 'peek' }]), s(0, 2, 0, [{ t: 'peek' }])),
  def('quickhands', '快手', 'pick', 'starter', s(1, 1, 0, [{ t: 'chain', kind: 'pick', per: 1 }]), s(1, 1, 0, [{ t: 'chain', kind: 'pick', per: 2 }])),

  // ── 撬：安静、靠连着翻 ──
  def('hydraulic', '液压钳', 'pick', 'common', s(1, 3), s(1, 4)),
  def('steady', '稳手', 'pick', 'common', s(0, 2, 0, [{ t: 'quiet', max: 2, bonus: 2 }]), s(0, 2, 0, [{ t: 'quiet', max: 3, bonus: 3 }])),
  def('thirdhand', '第三只手', 'pick', 'rare', s(0, 1, 0, [{ t: 'nth', n: 3, bonus: 4 }]), s(0, 1, 0, [{ t: 'nth', n: 3, bonus: 6 }])),
  def('masterkey', '万能钥匙', 'pick', 'rare', s(0, 2, 0, [{ t: 'chain', kind: 'pick', per: 2 }]), s(0, 2, 0, [{ t: 'chain', kind: 'pick', per: 3 }])),

  // ── 钻：响、进度大 ──
  def('lance', '热熔枪', 'drill', 'common', s(4, 8), s(4, 11)),
  def('chaindrill', '连环钻', 'drill', 'rare', s(2, 3, 0, [{ t: 'afterKind', kind: 'drill', bonus: 4 }]), s(2, 4, 0, [{ t: 'afterKind', kind: 'drill', bonus: 6 }])),
  def('shaped', '定向爆破', 'drill', 'rare', s(3, 6, 0, [{ t: 'nth', n: 4, bonus: 5 }]), s(3, 7, 0, [{ t: 'nth', n: 4, bonus: 8 }])),

  // ── 黑：不出声，改规则 ──
  def('jammer', '干扰器', 'hack', 'common', s(0, 0, 0, [{ t: 'cap', add: 2 }]), s(0, 1, 0, [{ t: 'cap', add: 3 }])),
  def('terminal', '黑客终端', 'hack', 'common', s(1, 2, 0, [{ t: 'chain', kind: 'hack', per: 2 }]), s(1, 2, 0, [{ t: 'chain', kind: 'hack', per: 3 }])),
  def('camloop', '监控回放', 'hack', 'rare', s(0, 1, 0, [{ t: 'peek' }, { t: 'cap', add: 1 }]), s(0, 2, 0, [{ t: 'peek' }, { t: 'cap', add: 2 }])),

  // ── 身法：压噪音、奔逃跑得快 ──
  def('catstep', '猫步', 'move', 'common', s(-2, 0, 1), s(-3, 0, 2)),
  def('rappel', '速降索', 'move', 'common', s(1, 1, 2), s(1, 2, 3)),
  def('smoke', '烟雾弹', 'move', 'rare', s(0, 0, 1, [{ t: 'bustShield' }]), s(-1, 0, 1, [{ t: 'bustShield' }]), true),
  def('hideout', '藏身处', 'move', 'rare', s(0, 0, 0, [{ t: 'cool', max: 2 }]), s(0, 0, 0, [{ t: 'cool', max: 3 }]), true),

  // ── 财神：回报跟着这一回合真正担着的风险走，不跟"包里有多少"走 ──
  def('wealthgod', '财神砸脸', 'payoff', 'mythic', s(1, 0, 0, [{ t: 'noiseScale', mul: 1 }]), s(1, 0, 0, [{ t: 'noiseScale', mul: 1.5 }])),
  def('counterweight', '黄金配重', 'payoff', 'rare', s(0, 1, 0, [{ t: 'perLoot', bonus: 3 }]), s(0, 1, 0, [{ t: 'perLoot', bonus: 4 }])),
  def('falsebottom', '走私夹层', 'payoff', 'rare', s(0, 1, 0, [{ t: 'silenceNextLoot' }]), s(0, 2, 1, [{ t: 'silenceNextLoot' }])),
  def('brickbait', '抛砖引玉', 'payoff', 'mythic', s(0, 0, 0, [{ t: 'sacrifice', bonus: 6 }]), s(0, 0, 0, [{ t: 'sacrifice', bonus: 9 }])),
  def('appraisal', '溢价鉴定', 'payoff', 'rare', s(0, 1, 0, [{ t: 'appraise', pct: 50 }]), s(0, 1, 0, [{ t: 'appraise', pct: 80 }])),
];

export const CARDS: Readonly<Record<string, CardDef>> = Object.fromEntries(LIST.map((c) => [c.id, c]));
export const CARD_LIST: readonly CardDef[] = LIST;

export const LOOT: Readonly<Record<string, LootDef>> = {
  silver: { id: 'silver', name: '银锭', noise: 2, value: 150, fragile: false },
  gold: { id: 'gold', name: '沉重金砖', noise: 3, value: 550, fragile: false },
  drive: { id: 'drive', name: '加密硬盘', noise: 2, value: 350, fragile: true },
  redcore: { id: 'redcore', name: '不稳定红核', noise: 4, value: 1000, fragile: false },
};
export const LOOT_LIST: readonly LootDef[] = Object.values(LOOT);

/** 班底：每一趟都带的 10 张，丢不了 */
export const CREW_DECK: readonly string[] = ['crowbar', 'crowbar', 'crowbar', 'stethoscope', 'stethoscope', 'drill', 'drill', 'muffler', 'lookout', 'quickhands'];

export function cardDef(id: string): CardDef {
  const d = CARDS[id];
  if (d === undefined) throw new Error(`没有这张牌：${id}`);
  return d;
}

export function lootDef(id: string): LootDef {
  const d = LOOT[id];
  if (d === undefined) throw new Error(`没有这件战利品：${id}`);
  return d;
}

export function statsOf(d: CardDef, upgraded: boolean): CardStats {
  return upgraded ? d.up : d.base;
}

function fxText(f: Fx): string {
  switch (f.t) {
    case 'chain':
      return t('本回合每翻出过一张【{kind}】牌，进度 +{per}', { kind: t(KIND_NAME[f.kind]), per: f.per });
    case 'afterKind':
      return t('上一张是【{kind}】牌：进度 +{bonus}', { kind: t(KIND_NAME[f.kind]), bonus: f.bonus });
    case 'nth':
      return t('是本回合第 {n} 张或更后：进度 +{bonus}', { n: f.n, bonus: f.bonus });
    case 'cap':
      return t('本回合噪音上限 +{add}', { add: f.add });
    case 'peek':
      return t('亮出牌库顶的一张');
    case 'noiseScale':
      return f.mul === 1 ? t('进度 + 本回合当前噪音') : t('进度 + 本回合当前噪音 ×{mul}', { mul: f.mul });
    case 'perLoot':
      return t('本回合每翻出过一张战利品，进度 +{bonus}', { bonus: f.bonus });
    case 'silenceNextLoot':
      return t('本回合下一张战利品不出声');
    case 'appraise':
      return t('上一张是战利品：它本局售价 +{pct}%', { pct: f.pct });
    case 'quiet':
      return t('翻出后噪音不超过 {max}：进度 +{bonus}', { max: f.max, bonus: f.bonus });
    case 'bustShield':
      return t('本回合爆牌也不丢进度');
    case 'sacrifice':
      return t('可销毁本回合翻出的一张战利品：抹掉它的噪音，进度 +{bonus}', { bonus: f.bonus });
    case 'cool':
      return t('收手时本回合噪音不超过 {max}：警戒 -1', { max: f.max });
  }
}

/** 牌面上的那几行字 */
export function describe(d: CardDef, upgraded: boolean): string[] {
  const st = statsOf(d, upgraded);
  const lines = st.fx.map(fxText);
  if (st.dist > 0) lines.push(t('奔逃时多走 {dist} 步', { dist: st.dist }));
  if (d.exhaust) lines.push(t('一次性'));
  return lines;
}

export function describeLoot(l: LootDef): string[] {
  const lines = [t('没有用处，只会出声')];
  if (l.fragile) lines.push(t('易碎：爆牌时在场 → 售价减半'));
  return lines;
}

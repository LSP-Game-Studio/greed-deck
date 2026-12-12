// 3D 牌的贴图：一张图左半是牌面、右半是牌背，2D 画布现画（没有美术资源）。台面的"蓝图"也在这里画。
// 牌面只放远看也认得出的东西：左上噪音、右上进度、中间一个大字、下面牌名；细则在界面的提示里。
import { isSourceLanguage, t } from '@dream/i18n';
import { cardDef, lootDef, statsOf } from '@greed/kernel';
import { FONT_FAMILY, KIND_HEX, LOOT_HEX } from './theme';

function fitFont(g: Ctx, text: string, weight: number, maxPx: number, minPx: number, maxW: number): string {
  for (let px = maxPx; px >= minPx; px -= 2) {
    const f = `${weight} ${px}px ${FONT_FAMILY}`;
    g.font = f;
    if (g.measureText(text).width <= maxW) return f;
  }
  return `${weight} ${minPx}px ${FONT_FAMILY}`;
}

export const CARD_TEX_W = 768;
export const CARD_TEX_H = 528;
const FACE_W = CARD_TEX_W / 2;

type Ctx = OffscreenCanvasRenderingContext2D;

export interface Pixels {
  pixels: Uint8Array;
  width: number;
  height: number;
}

function roundRect(g: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function badge(g: Ctx, cx: number, cy: number, r: number, fill: string, ring: string, label: string, ink: string): void {
  g.beginPath();
  g.arc(cx, cy, r, 0, Math.PI * 2);
  g.fillStyle = fill;
  g.fill();
  g.lineWidth = 6;
  g.strokeStyle = ring;
  g.stroke();
  g.fillStyle = ink;
  g.font = `900 ${Math.round(r * 1.25)}px ${FONT_FAMILY}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(label, cx, cy + r * 0.06);
}

function paintBack(g: Ctx, x0: number): void {
  const w = FACE_W;
  const h = CARD_TEX_H;
  g.fillStyle = '#E9E2D0';
  g.fillRect(x0, 0, w, h);
  roundRect(g, x0 + 14, 14, w - 28, h - 28, 26);
  const grad = g.createLinearGradient(x0, 0, x0 + w, h);
  grad.addColorStop(0, '#16233A');
  grad.addColorStop(1, '#0B1322');
  g.fillStyle = grad;
  g.fill();
  g.save();
  roundRect(g, x0 + 14, 14, w - 28, h - 28, 26);
  g.clip();
  // 斜格
  g.strokeStyle = 'rgba(242, 201, 76, 0.16)';
  g.lineWidth = 3;
  for (let i = -h; i < w + h; i += 34) {
    g.beginPath();
    g.moveTo(x0 + i, 0);
    g.lineTo(x0 + i + h, h);
    g.stroke();
    g.beginPath();
    g.moveTo(x0 + i + h, 0);
    g.lineTo(x0 + i, h);
    g.stroke();
  }
  g.restore();
  // 中间的徽记：一块金砖
  g.save();
  g.translate(x0 + w / 2, h / 2);
  g.rotate(-0.12);
  roundRect(g, -78, -48, 156, 96, 14);
  g.fillStyle = '#F2C94C';
  g.fill();
  g.lineWidth = 8;
  g.strokeStyle = '#8A6A14';
  g.stroke();
  g.fillStyle = '#5A430A';
  const backMark = t('贪');
  g.font = isSourceLanguage() ? `900 62px ${FONT_FAMILY}` : fitFont(g, backMark, 900, 36, 22, 132);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(backMark, 0, isSourceLanguage() ? 4 : 2);
  g.restore();
  roundRect(g, x0 + 26, 26, w - 52, h - 52, 18);
  g.strokeStyle = 'rgba(242, 201, 76, 0.55)';
  g.lineWidth = 4;
  g.stroke();
  // 最右一列留给牌的侧边取色
  g.fillStyle = '#E9E2D0';
  g.fillRect(x0 + w - 4, 0, 4, h);
}

function paintToolFace(g: Ctx, id: string, up: boolean): void {
  const d = cardDef(id);
  const st = statsOf(d, up);
  const k = KIND_HEX[d.kind];
  const w = FACE_W;
  const h = CARD_TEX_H;
  g.fillStyle = '#E9E2D0';
  g.fillRect(0, 0, w, h);
  roundRect(g, 12, 12, w - 24, h - 24, 26);
  const grad = g.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, k.dark);
  grad.addColorStop(1, '#0C111A');
  g.fillStyle = grad;
  g.fill();
  // 上面一条色带
  g.save();
  roundRect(g, 12, 12, w - 24, h - 24, 26);
  g.clip();
  g.fillStyle = k.main;
  g.fillRect(0, 0, w, 20);
  g.globalAlpha = 0.16;
  g.beginPath();
  g.arc(w / 2, h * 0.47, 150, 0, Math.PI * 2);
  g.fill();
  g.restore();
  // 中间的大字
  const glyph = isSourceLanguage() ? t(k.glyph) : t(k.glyph).toUpperCase();
  g.fillStyle = k.main;
  g.font = isSourceLanguage() ? `900 190px ${FONT_FAMILY}` : fitFont(g, glyph, 900, 96, 48, w - 84);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(glyph, w / 2, h * 0.48);
  // 左上：噪音；右上：进度
  const quiet = st.noise <= 0;
  badge(g, 74, 84, 52, quiet ? '#12512E' : st.noise >= 3 ? '#B3261E' : '#8A4B12', quiet ? '#59D68A' : st.noise >= 3 ? '#FF8A80' : '#FFB05C', `${st.noise}`, '#FFFFFF');
  badge(g, w - 74, 84, 52, '#0E1826', k.main, `${st.progress}`, k.ink);
  const noiseLabel = t('噪音');
  const progLabel = t('进度');
  g.fillStyle = 'rgba(255,255,255,0.75)';
  g.font = isSourceLanguage() ? `700 26px ${FONT_FAMILY}` : fitFont(g, noiseLabel, 700, 22, 16, 118);
  g.fillText(noiseLabel, 74, 158);
  g.font = isSourceLanguage() ? `700 26px ${FONT_FAMILY}` : fitFont(g, progLabel, 700, 22, 16, 118);
  g.fillText(progLabel, w - 74, 158);
  // 牌名
  roundRect(g, 30, h - 142, w - 60, 84, 16);
  g.fillStyle = 'rgba(5, 8, 13, 0.78)';
  g.fill();
  g.fillStyle = up ? '#F2C94C' : '#F4F7FB';
  const cardTitle = t(d.name) + (up ? '+' : '');
  g.font = isSourceLanguage() ? `800 ${d.name.length >= 5 ? 44 : 52}px ${FONT_FAMILY}` : fitFont(g, cardTitle, 800, 38, 22, w - 84);
  g.fillText(cardTitle, w / 2, h - 98);
  // 有特殊效果的角标
  if (st.fx.length > 0 || st.dist > 0 || d.exhaust) {
    const tagText = d.exhaust ? t('◆ 一次性 ◆') : t('◆ 有效果 ◆');
    g.fillStyle = k.main;
    g.font = isSourceLanguage() ? `700 24px ${FONT_FAMILY}` : fitFont(g, tagText, 700, 22, 16, w - 64);
    g.fillText(tagText, w / 2, h - 36);
  }
}

function paintLootFace(g: Ctx, id: string, broken: boolean): void {
  const l = lootDef(id);
  const k = LOOT_HEX[id] ?? LOOT_HEX.silver!;
  const w = FACE_W;
  const h = CARD_TEX_H;
  g.fillStyle = '#E9E2D0';
  g.fillRect(0, 0, w, h);
  roundRect(g, 12, 12, w - 24, h - 24, 26);
  const grad = g.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, k.a);
  grad.addColorStop(1, k.b);
  g.fillStyle = grad;
  g.fill();
  // 警示条纹
  g.save();
  roundRect(g, 12, 12, w - 24, h - 24, 26);
  g.clip();
  g.fillStyle = 'rgba(0,0,0,0.16)';
  for (let i = -h; i < w; i += 56) {
    g.beginPath();
    g.moveTo(i, h);
    g.lineTo(i + 28, h);
    g.lineTo(i + 28 + h, 0);
    g.lineTo(i + h, 0);
    g.closePath();
    g.fill();
  }
  g.restore();
  const glyph = isSourceLanguage() ? t(k.glyph) : t(k.glyph).toUpperCase();
  g.fillStyle = k.ink;
  g.font = isSourceLanguage() ? `900 200px ${FONT_FAMILY}` : fitFont(g, glyph, 900, 96, 48, w - 84);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(glyph, w / 2, h * 0.47);
  badge(g, 74, 84, 52, '#B3261E', '#FFFFFF', `${l.noise}`, '#FFFFFF');
  const noiseLabel = t('噪音');
  g.font = isSourceLanguage() ? `800 26px ${FONT_FAMILY}` : fitFont(g, noiseLabel, 800, 22, 16, 118);
  g.fillStyle = k.ink;
  g.fillText(noiseLabel, 74, 158);
  // 右上：售价
  roundRect(g, w - 176, 46, 150, 62, 14);
  g.fillStyle = 'rgba(5, 8, 13, 0.82)';
  g.fill();
  g.fillStyle = '#F2C94C';
  g.font = `800 38px ${FONT_FAMILY}`;
  g.fillText(`$${Math.round(l.value * (broken ? 0.5 : 1))}`, w - 101, 79);
  roundRect(g, 30, h - 142, w - 60, 84, 16);
  g.fillStyle = 'rgba(5, 8, 13, 0.82)';
  g.fill();
  g.fillStyle = '#F4F7FB';
  const lootTitle = t(l.name);
  g.font = isSourceLanguage() ? `800 ${l.name.length >= 5 ? 42 : 52}px ${FONT_FAMILY}` : fitFont(g, lootTitle, 800, 38, 22, w - 84);
  g.fillText(lootTitle, w / 2, h - 98);
  const tagText = broken ? t('✕ 已经碎了 ✕') : l.fragile ? t('◆ 易碎 ◆') : t('◆ 赃物 ◆');
  g.fillStyle = k.ink;
  g.font = isSourceLanguage() ? `800 24px ${FONT_FAMILY}` : fitFont(g, tagText, 800, 22, 16, w - 64);
  g.fillText(tagText, w / 2, h - 36);
}

function read(canvas: OffscreenCanvas, g: Ctx): Pixels {
  const img = g.getImageData(0, 0, canvas.width, canvas.height);
  return { pixels: new Uint8Array(img.data.buffer.slice(0)), width: canvas.width, height: canvas.height };
}

/** 一张牌的贴图：左半牌面、右半牌背 */
export function cardPixels(id: string, loot: boolean, up: boolean, broken: boolean): Pixels {
  const canvas = new OffscreenCanvas(CARD_TEX_W, CARD_TEX_H);
  const g = canvas.getContext('2d')!;
  if (loot) paintLootFace(g, id, broken);
  else paintToolFace(g, id, up);
  paintBack(g, FACE_W);
  return read(canvas, g);
}

/** 只有牌背（牌库那一摞最上面那张） */
export function backPixels(): Pixels {
  const canvas = new OffscreenCanvas(CARD_TEX_W, CARD_TEX_H);
  const g = canvas.getContext('2d')!;
  paintBack(g, 0);
  paintBack(g, FACE_W);
  return read(canvas, g);
}

export const MAT_TEX_W = 1536;
export const MAT_TEX_H = 896;

/** 台面：一张金库的蓝图，标出牌库、翻牌区、弃牌的位置。zones 是各区在贴图上的矩形（0–1） */
export function matPixels(zones: { deck: [number, number, number, number]; discard: [number, number, number, number]; row: [number, number, number, number] }): Pixels {
  const canvas = new OffscreenCanvas(MAT_TEX_W, MAT_TEX_H);
  const g = canvas.getContext('2d')!;
  const w = MAT_TEX_W;
  const h = MAT_TEX_H;
  const grad = g.createRadialGradient(w / 2, h / 2, 80, w / 2, h / 2, w * 0.62);
  grad.addColorStop(0, '#16304F');
  grad.addColorStop(1, '#0B1A2E');
  g.fillStyle = grad;
  g.fillRect(0, 0, w, h);
  // 蓝图的格子
  g.strokeStyle = 'rgba(120, 170, 230, 0.10)';
  g.lineWidth = 2;
  for (let x = 0; x <= w; x += 64) {
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, h);
    g.stroke();
  }
  for (let y = 0; y <= h; y += 64) {
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(w, y);
    g.stroke();
  }
  // 金库平面图：几间房、一个圆的库门
  g.strokeStyle = 'rgba(140, 190, 245, 0.16)';
  g.lineWidth = 5;
  g.strokeRect(96, 80, 420, 250);
  g.strokeRect(516, 80, 300, 160);
  g.strokeRect(w - 560, h - 360, 460, 270);
  g.beginPath();
  g.arc(w - 330, h - 225, 96, 0, Math.PI * 2);
  g.stroke();
  g.beginPath();
  g.arc(w - 330, h - 225, 64, 0, Math.PI * 2);
  g.stroke();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    g.beginPath();
    g.moveTo(w - 330 + Math.cos(a) * 64, h - 225 + Math.sin(a) * 64);
    g.lineTo(w - 330 + Math.cos(a) * 96, h - 225 + Math.sin(a) * 96);
    g.stroke();
  }
  g.setLineDash([18, 14]);
  g.beginPath();
  g.moveTo(140, h - 120);
  g.lineTo(420, h - 120);
  g.lineTo(420, 380);
  g.lineTo(760, 380);
  g.stroke();
  g.setLineDash([]);
  const zone = (r: [number, number, number, number], label: string, color: string): void => {
    const x = r[0] * w;
    const y = r[1] * h;
    const zw = r[2] * w;
    const zh = r[3] * h;
    roundRect(g, x, y, zw, zh, 22);
    g.fillStyle = 'rgba(5, 10, 18, 0.34)';
    g.fill();
    g.strokeStyle = color;
    g.lineWidth = 5;
    g.setLineDash([22, 12]);
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = color;
    g.font = `800 30px ${FONT_FAMILY}`;
    g.textAlign = 'center';
    g.textBaseline = 'bottom';
    g.fillText(label, x + zw / 2, y - 10);
  };
  zone(zones.deck, t('牌 库'), 'rgba(242, 201, 76, 0.75)');
  zone(zones.discard, t('弃 牌'), 'rgba(159, 176, 200, 0.6)');
  zone(zones.row, t('本 回 合 翻 开 的 牌'), 'rgba(90, 209, 230, 0.55)');
  return read(canvas, g);
}

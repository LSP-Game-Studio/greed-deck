// 作业台的 3D 场景：一张铺着蓝图的台子、左边牌库、中间这一回合翻开的一排、右边弃牌堆，头顶一盏灯。
// 这里只管"画"：规则在内核。Game 每做一步就告诉这里发生了什么（翻了哪张、收手、爆牌、丢掉），这里把牌摆过去。
// 翻牌是这个游戏最要紧的一下：牌从牌库顶抬起来、翻面、落到位置上（一道弧线），落地时灯闪一下。
// 警戒越高，台子后面那盏红灯越亮、闪得越急。动画按 update(dt) 的时间走：快进（QA）时 dt 很大，一步到位。
import { buildEnvMap, hexToLinear, studioEnv } from '@dream/engine';
import type { Instance, Material, Mesh, PointLight, Renderer } from '@dream/engine';
import type { Vec3 } from '@dream/format';
import { Geo, box, buildMesh } from '@dream/procgen';
import { backPixels, cardPixels, matPixels } from './cardart';

export const TABLE = { w: 4.9, d: 3.0, h: 0.12 };
export const CARD = { w: 0.5, h: 0.6875, t: 0.008 };
// 左右两边各有一块界面面板（约 300 界面单位宽）：三样东西都摆在中间那一段里
const DECK_POS: Vec3 = [-1.72, 0, 0.1];
const DISCARD_POS: Vec3 = [1.72, 0, 0.1];
const ROW = { x: 0, z: 0.1, width: 2.4 };
/** 亮着的牌库顶：立在牌库上方 */
const PEEK_POS: Vec3 = [-1.72, 0.62, 0.02];

export interface CardKey {
  id: string;
  loot: boolean;
  up: boolean;
  broken: boolean;
}

interface CardView {
  uid: number;
  inst: Instance;
  // 现在的样子
  x: number;
  y: number;
  z: number;
  /** 翻面的角度：π = 背面朝上，0 = 正面朝上 */
  flip: number;
  yaw: number;
  scale: number;
  // 动画：从哪到哪
  fx: number;
  fy: number;
  fz: number;
  fflip: number;
  fyaw: number;
  fscale: number;
  tx: number;
  ty: number;
  tz: number;
  tflip: number;
  tyaw: number;
  tscale: number;
  /** 弧线抬多高 */
  arc: number;
  t: number;
  dur: number;
  delay: number;
  /** 动画走完之后拿掉 */
  dieAfter: boolean;
  /** 落地时闪一下 */
  land: boolean;
  /** 抖动（爆牌前的那一下） */
  shake: number;
}

function ease(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function compose(out: Float32Array, x: number, y: number, z: number, yaw: number, flip: number, s: number): void {
  const c = Math.cos(yaw);
  const sn = Math.sin(yaw);
  const ca = Math.cos(flip);
  const sa = Math.sin(flip);
  out[0] = c * ca * s;
  out[1] = sa * s;
  out[2] = -sn * ca * s;
  out[3] = 0;
  out[4] = -c * sa * s;
  out[5] = ca * s;
  out[6] = sn * sa * s;
  out[7] = 0;
  out[8] = sn * s;
  out[9] = 0;
  out[10] = c * s;
  out[11] = 0;
  out[12] = x;
  out[13] = y;
  out[14] = z;
  out[15] = 1;
}

/** 一张牌的网格：平躺在 xz 平面上，正面朝 +y，牌头朝 −z（屏幕上方）。贴图左半是正面、右半是背面 */
function cardGeo(): Geo {
  const g = new Geo();
  const w = CARD.w / 2;
  const h = CARD.h / 2;
  const t = CARD.t / 2;
  const white: Vec3 = [1, 1, 1];
  g.quad([-w, t, h], [w, t, h], [w, t, -h], [-w, t, -h], white, undefined, [[0, 1], [0.5, 1], [0.5, 0], [0, 0]]);
  g.quad([-w, -t, -h], [w, -t, -h], [w, -t, h], [-w, -t, h], white, undefined, [[1, 0], [0.5, 0], [0.5, 1], [1, 1]]);
  // 四条侧边：取贴图最右一列的纸色
  const e: [number, number] = [0.998, 0.5];
  const uv: [[number, number], [number, number], [number, number], [number, number]] = [e, e, e, e];
  g.quad([-w, -t, h], [w, -t, h], [w, t, h], [-w, t, h], white, undefined, uv);
  g.quad([w, -t, -h], [-w, -t, -h], [-w, t, -h], [w, t, -h], white, undefined, uv);
  g.quad([w, -t, h], [w, -t, -h], [w, t, -h], [w, t, h], white, undefined, uv);
  g.quad([-w, -t, -h], [-w, -t, h], [-w, t, h], [-w, t, -h], white, undefined, uv);
  return g;
}

export class TableScene {
  private readonly cardMesh: Mesh;
  private readonly materials = new Map<string, Material>();
  private readonly backMaterial: Material;
  private readonly views = new Map<number, CardView>();
  /** 这一回合翻开的那一排（按先后） */
  private row: number[] = [];
  /** 飞走中的牌（不在排里了） */
  private readonly leaving: CardView[] = [];
  private readonly deckStack: Instance;
  private readonly deckTop: Instance;
  private readonly discardStack: Instance;
  private readonly discardTop: Instance;
  private peek: { inst: Instance; key: string } | null = null;
  private readonly m = new Float32Array(16);
  private deckCount = 0;
  private discardCount = 0;
  private readonly lamp: PointLight;
  private readonly alarm: PointLight;
  private heat = 0;
  private time = 0;
  /** 噪音占上限的比例：灯跟着发紧 */
  private tension = 0;
  private nextTemp = -1;
  /** 落地的那一下：外面（声音、震屏）要知道 */
  onLand: ((uid: number) => void) | null = null;

  private constructor(private readonly r: Renderer) {
    this.cardMesh = r.createMesh(buildMesh(cardGeo(), 'card', { ao: false }));
    const back = backPixels();
    this.backMaterial = r.createMaterial({ name: 'card-back', kind: 'pbr', baseColor: [1, 1, 1, 1], texture: r.createTextureFromPixels(back.pixels, back.width, back.height, true), roughness: 0.55, specular: 0.04, outline: false });
    this.buildTable();
    const stackMat = r.createMaterial({ name: 'stack', kind: 'pbr', baseColor: [0.82, 0.78, 0.68, 1], roughness: 0.7, outline: false });
    const stackMesh = r.createMesh(buildMesh(box([CARD.w, 1, CARD.h], { col: [1, 1, 1], base: true }), 'stack', { ao: false }), [stackMat]);
    this.deckStack = r.addStatic(stackMesh, { castShadow: true });
    this.discardStack = r.addStatic(stackMesh, { castShadow: true });
    this.deckTop = r.addStatic(this.cardMesh, { materials: [this.backMaterial], castShadow: false });
    this.discardTop = r.addStatic(this.cardMesh, { materials: [this.backMaterial], castShadow: false });
    this.lamp = r.lights.add({ position: [0, 2.3, 0.4], color: [1, 0.86, 0.62], intensity: 2.6, radius: 6.5 });
    this.alarm = r.lights.add({ position: [0, 1.5, -2.2], color: [1, 0.08, 0.05], intensity: 0, radius: 7 });
    this.setPiles(0, 0);
  }

  static create(r: Renderer): TableScene {
    applyLook(r);
    return new TableScene(r);
  }

  private buildTable(): void {
    const r = this.r;
    const u = (x: number): number => (x + TABLE.w / 2) / TABLE.w;
    const v = (z: number): number => (z + TABLE.d / 2) / TABLE.d;
    const zone = (cx: number, cz: number, w: number, d: number): [number, number, number, number] => [u(cx - w / 2), v(cz - d / 2), w / TABLE.w, d / TABLE.d];
    const mat = matPixels({
      deck: zone(DECK_POS[0], DECK_POS[2], CARD.w + 0.2, CARD.h + 0.2),
      discard: zone(DISCARD_POS[0], DISCARD_POS[2], CARD.w + 0.2, CARD.h + 0.2),
      row: zone(ROW.x, ROW.z, ROW.width + 0.15, CARD.h + 0.2),
    });
    const matTex = r.createTextureFromPixels(mat.pixels, mat.width, mat.height, true);
    const top = new Geo();
    const hw = TABLE.w / 2;
    const hd = TABLE.d / 2;
    top.quad([-hw, 0, hd], [hw, 0, hd], [hw, 0, -hd], [-hw, 0, -hd], [1, 1, 1], undefined, [[0, 1], [1, 1], [1, 0], [0, 0]]);
    const topMesh = r.createMesh(buildMesh(top, 'mat', { ao: false }), [r.createMaterial({ name: 'mat', kind: 'pbr', baseColor: [1, 1, 1, 1], texture: matTex, roughness: 0.92, specular: 0.02, envScale: 0.3, outline: false })]);
    r.addStatic(topMesh, { castShadow: false, terrain: true });
    // 台身：一圈深色的木边，比台面宽一点
    const wood = hexToLinear('#2A1B14');
    const frame = box([TABLE.w + 0.36, TABLE.h, TABLE.d + 0.36], { col: wood, bevel: 0.03 });
    frame.translate(0, -TABLE.h / 2 - 0.004, 0);
    const frameMesh = r.createMesh(buildMesh(frame, 'frame', { ao: false }), [r.createMaterial({ name: 'frame', kind: 'pbr', baseColor: [1, 1, 1, 1], roughness: 0.5, specular: 0.04, outline: false })]);
    r.addStatic(frameMesh, { castShadow: true });
    // 地：很暗的一大片
    const floor = box([40, 0.1, 40], { col: hexToLinear('#0A0D12') });
    floor.translate(0, -1.2, 0);
    const floorMesh = r.createMesh(buildMesh(floor, 'floor', { ao: false }), [r.createMaterial({ name: 'floor', kind: 'pbr', baseColor: [1, 1, 1, 1], roughness: 0.95, outline: false })]);
    r.addStatic(floorMesh, { castShadow: false, terrain: true });
  }

  private material(k: CardKey): Material {
    const key = `${k.id}|${k.loot ? 1 : 0}|${k.up ? 1 : 0}|${k.broken ? 1 : 0}`;
    let m = this.materials.get(key);
    if (m === undefined) {
      const px = cardPixels(k.id, k.loot, k.up, k.broken);
      m = this.r.createMaterial({ name: `card-${key}`, kind: 'pbr', baseColor: [1, 1, 1, 1], texture: this.r.createTextureFromPixels(px.pixels, px.width, px.height, true), roughness: 0.5, specular: 0.04, outline: false });
      this.materials.set(key, m);
    }
    return m;
  }

  /** 先把这些牌面的贴图画好（开局时调：免得第一次翻到时卡一下） */
  prewarm(keys: readonly CardKey[]): void {
    for (const k of keys) this.material(k);
  }

  // ───────────────────────── 两摞牌 ─────────────────────────

  setPiles(deck: number, discard: number): void {
    this.deckCount = deck;
    this.discardCount = discard;
    this.placeStack(this.deckStack, this.deckTop, DECK_POS, deck);
    this.placeStack(this.discardStack, this.discardTop, DISCARD_POS, discard);
  }

  private stackHeight(n: number): number {
    return Math.max(0, n) * CARD.t * 1.6;
  }

  private placeStack(stack: Instance, top: Instance, pos: Vec3, n: number): void {
    const h = this.stackHeight(n);
    stack.visible = n > 0;
    top.visible = n > 0;
    if (n <= 0) return;
    const m = this.m;
    m.fill(0);
    m[0] = 1;
    m[5] = h;
    m[10] = 1;
    m[12] = pos[0];
    m[13] = 0;
    m[14] = pos[2];
    m[15] = 1;
    stack.setMatrix(m);
    compose(m, pos[0], h + CARD.t / 2, pos[2], 0, Math.PI, 1);
    top.setMatrix(m);
  }

  // ───────────────────────── 翻开的那一排 ─────────────────────────

  private slot(i: number, n: number): { x: number; y: number; z: number; yaw: number; scale: number } {
    const gap = CARD.w + 0.07;
    const spacing = n <= 1 ? 0 : Math.min(gap, (ROW.width - CARD.w) / (n - 1));
    const x = ROW.x + (i - (n - 1) / 2) * spacing;
    // 挤的时候后翻的压在先翻的上面
    return { x, y: CARD.t / 2 + 0.002 + i * 0.0016, z: ROW.z, yaw: (((i * 37) % 7) - 3) * 0.012, scale: 1 };
  }

  private newView(uid: number, k: CardKey, x: number, y: number, z: number, flip: number): CardView {
    const inst = this.r.addStatic(this.cardMesh, { materials: [this.material(k)], castShadow: true, rim: false });
    const v: CardView = { uid, inst, x, y, z, flip, yaw: 0, scale: 1, fx: x, fy: y, fz: z, fflip: flip, fyaw: 0, fscale: 1, tx: x, ty: y, tz: z, tflip: flip, tyaw: 0, tscale: 1, arc: 0, t: 1, dur: 1, delay: 0, dieAfter: false, land: false, shake: 0 };
    compose(this.m, x, y, z, 0, flip, 1);
    inst.setMatrix(this.m);
    return v;
  }

  private go(v: CardView, to: { x: number; y: number; z: number; flip?: number; yaw?: number; scale?: number }, dur: number, arc = 0, delay = 0): void {
    v.fx = v.x;
    v.fy = v.y;
    v.fz = v.z;
    v.fflip = v.flip;
    v.fyaw = v.yaw;
    v.fscale = v.scale;
    v.tx = to.x;
    v.ty = to.y;
    v.tz = to.z;
    v.tflip = to.flip ?? v.flip;
    v.tyaw = to.yaw ?? v.yaw;
    v.tscale = to.scale ?? v.scale;
    v.arc = arc;
    v.t = 0;
    v.dur = Math.max(1e-4, dur);
    v.delay = delay;
  }

  /** 翻一张：从牌库顶飞到这一排的下一个位置，途中翻面 */
  flipCard(uid: number, k: CardKey): void {
    const h = this.stackHeight(this.deckCount + 1);
    const v = this.newView(uid, k, DECK_POS[0], h + CARD.t, DECK_POS[2], Math.PI);
    this.views.set(uid, v);
    this.row.push(uid);
    const n = this.row.length;
    // 先把已经在排里的挪一挪
    this.row.forEach((id, i) => {
      const o = this.views.get(id)!;
      const s = this.slot(i, n);
      if (id === uid) {
        this.go(o, { ...s, flip: 0 }, 0.34, 0.55);
        o.land = true;
      } else this.go(o, { ...s, flip: 0 }, 0.22);
    });
  }

  /** 把一张牌从排里拿掉（奔逃时丢掉、被销毁）：往台子外面甩 */
  tossCard(uid: number): void {
    const v = this.views.get(uid);
    if (v === undefined) return;
    this.row = this.row.filter((id) => id !== uid);
    this.views.delete(uid);
    this.go(v, { x: v.x + (v.x >= 0 ? 1.2 : -1.2), y: 0.3, z: TABLE.d / 2 + 1.4, flip: Math.PI * 1.5, yaw: 1.4, scale: 0.8 }, 0.5, 0.7);
    v.dieAfter = true;
    this.leaving.push(v);
    const n = this.row.length;
    this.row.forEach((id, i) => this.go(this.views.get(id)!, { ...this.slot(i, n), flip: 0 }, 0.22));
  }

  /** 收手：这一排滑进弃牌堆 */
  bankRow(): void {
    this.sweep(0.3, false);
  }

  /** 爆牌：先抖一下、跳起来，再被扫进弃牌堆 */
  bustRow(): void {
    this.sweep(0.42, true);
  }

  private sweep(dur: number, bust: boolean): void {
    const h = this.stackHeight(this.discardCount);
    this.row.forEach((uid, i) => {
      const v = this.views.get(uid)!;
      this.views.delete(uid);
      if (bust) v.shake = 0.28;
      this.go(v, { x: DISCARD_POS[0], y: h + CARD.t + i * 0.002, z: DISCARD_POS[2], flip: bust ? Math.PI * 3 : Math.PI, yaw: 0, scale: 1 }, dur, bust ? 0.9 : 0.25, (bust ? 0.3 : 0.04) + i * 0.035);
      v.dieAfter = true;
      this.leaving.push(v);
    });
    this.row = [];
  }

  /** 这一排直接清掉（换房间、结算） */
  clearRow(): void {
    for (const uid of this.row) this.views.get(uid)?.inst.remove();
    for (const uid of this.row) this.views.delete(uid);
    this.row = [];
    for (const v of this.leaving) v.inst.remove();
    this.leaving.length = 0;
    this.showPeek(null);
  }

  /** 亮着的牌库顶：立在牌库后面给人看；null = 收起来 */
  showPeek(k: CardKey | null): void {
    const key = k === null ? '' : `${k.id}|${k.loot}|${k.up}|${k.broken}`;
    if (this.peek !== null && this.peek.key === key) return;
    this.peek?.inst.remove();
    this.peek = null;
    if (k === null) return;
    const inst = this.r.addStatic(this.cardMesh, { materials: [this.material(k)], castShadow: false, rim: false });
    compose(this.m, PEEK_POS[0], PEEK_POS[1], PEEK_POS[2], 0, 0, 0.9);
    // 朝相机立起来一点：绕 x 轴转
    const a = -0.95;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const m = this.m;
    m[4] = 0;
    m[5] = ca * 0.9;
    m[6] = -sa * 0.9;
    m[8] = 0;
    m[9] = sa * 0.9;
    m[10] = ca * 0.9;
    inst.setMatrix(m);
    this.peek = { inst, key };
  }

  /** 一张临时的牌从某处飞到某处（分赃时拿走的战利品飞进牌库） */
  flyToDeck(k: CardKey, from: Vec3): void {
    const v = this.newView(this.nextTemp--, k, from[0], from[1], from[2], 0);
    this.go(v, { x: DECK_POS[0], y: this.stackHeight(this.deckCount) + CARD.t, z: DECK_POS[2], flip: Math.PI, scale: 1 }, 0.5, 0.8);
    v.dieAfter = true;
    this.leaving.push(v);
  }

  // ───────────────────────── 气氛 ─────────────────────────

  setHeat(heat: number): void {
    this.heat = heat;
  }

  /** 噪音占上限的多少（0–1+）：越满灯越发紧 */
  setTension(x: number): void {
    this.tension = Math.max(0, Math.min(1.2, x));
  }

  /** 闪一下：翻到吵的牌、爆牌、得手 */
  flash(color: Vec3, intensity: number, life = 0.25): void {
    this.r.lights.flash({ position: [ROW.x, 0.9, ROW.z], color, intensity, radius: 5, life });
  }

  sparks(color: [number, number, number], count: number, at: Vec3 = [ROW.x, 0.15, ROW.z]): void {
    this.r.particles.burst({
      position: at,
      count,
      speed: [1.2, 3.4],
      life: [0.35, 0.9],
      size: [0.012, 0.035],
      spread: 1.2,
      radius: 0.5,
      color: [color[0], color[1], color[2], 1],
      colorEnd: [color[0], color[1] * 0.4, color[2] * 0.2, 0],
      gravity: 5,
      drag: 1.2,
      additive: 1,
      shape: 'spark',
      stretch: 0.03,
    });
  }

  get rowCenter(): Vec3 {
    return [ROW.x, 0.1, ROW.z];
  }

  get busy(): boolean {
    if (this.leaving.length > 0) return true;
    for (const v of this.views.values()) if (v.t < 1) return true;
    return this.heat > 0;
  }

  update(dt: number): void {
    this.time += dt;
    const step = (v: CardView): boolean => {
      if (v.t >= 1) return true;
      if (v.delay > 0) {
        v.delay -= dt;
        if (v.shake > 0) {
          // 抖
          compose(this.m, v.x + Math.sin(this.time * 90 + v.uid) * 0.012, v.y + 0.01, v.z + Math.cos(this.time * 70 + v.uid) * 0.012, v.yaw, v.flip, v.scale);
          v.inst.setMatrix(this.m);
        }
        if (v.delay > 0) return false;
      }
      v.t = Math.min(1, v.t + dt / v.dur);
      const e = ease(v.t);
      v.x = v.fx + (v.tx - v.fx) * e;
      v.z = v.fz + (v.tz - v.fz) * e;
      v.y = v.fy + (v.ty - v.fy) * e + Math.sin(Math.PI * v.t) * v.arc;
      v.flip = v.fflip + (v.tflip - v.fflip) * e;
      v.yaw = v.fyaw + (v.tyaw - v.fyaw) * e;
      v.scale = v.fscale + (v.tscale - v.fscale) * e;
      compose(this.m, v.x, v.y, v.z, v.yaw, v.flip, v.scale);
      v.inst.setMatrix(this.m);
      if (v.t >= 1 && v.land) {
        v.land = false;
        this.onLand?.(v.uid);
      }
      return v.t >= 1;
    };
    for (const v of this.views.values()) step(v);
    for (let i = this.leaving.length - 1; i >= 0; i--) {
      const v = this.leaving[i]!;
      if (step(v) && v.dieAfter) {
        v.inst.remove();
        this.leaving.splice(i, 1);
      }
    }
    // 红灯：警戒越高越亮、闪得越急
    const h = this.heat;
    const pulse = 0.5 + 0.5 * Math.sin(this.time * (1.6 + h * 1.5));
    this.alarm.intensity = h <= 0 ? 0 : (0.5 + h * 0.75) * (0.35 + 0.65 * pulse);
    // 主灯：噪音快满时发紧（略暗、偏冷）
    const k = this.tension;
    this.lamp.intensity = 2.6 - k * 0.55 - h * 0.12;
    this.lamp.color = [1, 0.86 - k * 0.1, 0.62 - k * 0.14];
    const p = this.r.post;
    p.vignette = 0.5 + h * 0.07;
    p.vignetteColor = [0.02 + h * 0.035, 0.015, 0.02];
  }
}

function applyLook(r: Renderer): void {
  r.camera.target = [0, 0, 0.22];
  r.camera.pitch = (58 * Math.PI) / 180;
  r.camera.yaw = 0;
  r.camera.distance = 7.4;
  r.camera.fov = (30 * Math.PI) / 180;
  r.camera.near = 0.1;
  r.camera.far = 60;

  r.light.direction = [0.15, 1, 0.35];
  r.light.color = [0.95, 0.88, 0.76];
  r.light.ambientSky = [0.1, 0.12, 0.17];
  r.light.ambientGround = [0.04, 0.04, 0.05];
  r.env.intensity = 1;
  r.env.diffuse = 0.05;
  r.setEnvironment(buildEnvMap(64, studioEnv({ walls: [0.012, 0.015, 0.022], floor: [0.01, 0.012, 0.016], lamps: [{ dir: [0.1, 1, 0.2], color: [9, 7.6, 5.4], size: 24 }] })));
  r.outline.mode = 'none';

  const s = r.shadow;
  s.bounds = { min: [-TABLE.w / 2 - 0.4, -0.2, -TABLE.d / 2 - 0.4], max: [TABLE.w / 2 + 0.4, 1.6, TABLE.d / 2 + 0.4] };
  s.resolution = 2048;
  s.normalBias = 1.2;
  s.softRadius = 2.2;

  const bg = hexToLinear('#06080C');
  r.background = [bg[0], bg[1], bg[2]];
  const f = r.fog;
  f.color = [bg[0], bg[1], bg[2]];
  f.start = 9;
  f.end = 22;
  f.heightBottom = -30;
  f.heightTop = -20;
  f.opacity = 0.9;

  const p = r.post;
  p.tonemap = 'filmic';
  p.exposure = 1.05;
  p.contrast = 1.06;
  p.saturation = 1.05;
  p.palette = 0;
  p.paper = 0;
  p.vignette = 0.5;
  p.vignetteInner = 0.4;
  p.vignetteOuter = 1.15;
  p.vignetteColor = [0.02, 0.015, 0.02];
  p.keepWidth = 0;
  p.ao = 0.5;
  p.aoRadius = 0.12;
  p.aoDistance = 14;
  r.bloom.strength = 0.35;
  r.bloom.threshold = 1.1;
}

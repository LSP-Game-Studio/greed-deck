// 游戏的外壳：把内核（规则）、场景（3D 台面）、界面、声音、输入接在一起。
//
// 一步怎么走：界面 / 键盘 → act(名字, 参数) → 调内核（当场算完）→ 把内核吐出来的事件排成一小段时间线
//   （翻牌飞过去 0.3 秒 → 落地的声音和闪光 → 爆牌 / 收手的动画……）。时间线没放完之前不接受下一步操作（locked）。
//   界面在牌落地的那一刻才刷新：数字是跟着牌变的。
// 存档：只存局外（Meta），每次结算、每次黑市操作之后写一遍。一趟打到一半关掉 = 这一趟没发生过。
// 地址参数：?seed=数字（固定随机）  ?fresh=1（不读存档）  ?mute=1  ?fast=1（动画一步到位，QA 用）
// 调试：window.__game（state / act / busy / find / cheat……）。
import type { Renderer } from '@dream/engine';
import { t } from '@dream/i18n';
import { cell, createCanvasMeasure, createUi } from '@dream/ui';
import type { Rgba, Ui, UiProbe } from '@dream/ui';
import {
  LOOT_LIST,
  RuleError,
  abortRoom,
  bagValue,
  bank,
  buyCard,
  buyGadget,
  buyGearSlot,
  buySafeSlot,
  capNow,
  cardDef,
  cardOf,
  chooseRoute,
  createMeta,
  deckBustRate,
  draftCard,
  dropLast,
  extract,
  flip,
  lootDef,
  nextBustChance,
  parseMeta,
  proceed,
  rerollMarket,
  resolvePending,
  settleRaid,
  skipLoot,
  startRaid,
  takeLoot,
  toggleInsure,
  toggleLoadout,
  upgradeCard,
  useGadget,
} from '@greed/kernel';
import type { CardInst, GadgetId, Meta, MetaResult, RaidEvent, RaidState, Settlement } from '@greed/kernel';
import { PREVIEW_FLIPS, buildHud } from './hud';
import type { HudCells, HudHost, Screen } from './hud';
import { TableScene } from './scene';
import type { CardKey } from './scene';
import type { Sound } from './sound';
import { C, riskColor } from './theme';

export interface KeyValue {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function memoryKv(): KeyValue {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
}

export interface GameOptions {
  renderer: Renderer;
  canvas: HTMLCanvasElement;
  kv: KeyValue;
  sound: Sound;
  params: URLSearchParams;
}

const SAVE_KEY = 'greed-deck.meta.v1';
const FLIP_SECONDS = 0.32;
/** 16:9 时相机离台面多远（和 scene.ts 的取景一致） */
const CAMERA_DISTANCE = 7.4;

/** 调试接口（QA 脚本用） */
export interface GameApi {
  state(): Record<string, unknown>;
  act(name: string, arg?: number | string): boolean;
  busy(): boolean;
  find(id: string): UiProbe | null;
  raid(): RaidState | null;
  meta(): Meta;
  cheat: {
    cash(n: number): void;
    heat(n: number): void;
    /** 把牌库顶摆成这几张（第一个在最上面） */
    stack(ids: string[]): boolean;
    /** 这间房的进度直接设成差 left 点做完 */
    almost(left: number): void;
  };
}

function keyOf(c: CardInst): CardKey {
  return { id: c.id, loot: c.loot, up: c.up, broken: c.broken };
}

export class Game implements HudHost {
  screen: Screen = 'hideout';
  meta: Meta;
  raid: RaidState | null = null;
  settlement: Settlement | null = null;
  toast: { text: string; color: Rgba } | null = null;
  readonly cells: HudCells = { noise: cell(0), noiseColor: cell<Rgba>(C.green), progress: cell(0), progressTrail: cell(0), pop: cell(1) };

  private readonly r: Renderer;
  private readonly canvas: HTMLCanvasElement;
  private readonly kv: KeyValue;
  private readonly sound: Sound;
  private readonly ui: Ui;
  private readonly scene: TableScene;
  private readonly fast: boolean;
  private time = 0;
  private last = 0;
  private dirty = true;
  private lockUntil = 0;
  private wasLocked = false;
  private toastUntil = 0;
  private shake = 0;
  private cssW = 0;
  private cssH = 0;
  private readonly queue: { at: number; fn: () => void }[] = [];
  private readonly target = { noise: 0, progress: 0, trail: 0 };
  private frames = 0;
  private readyResolve: (() => void) | null = null;
  readonly ready: Promise<void>;

  private constructor(o: GameOptions, scene: TableScene, ui: Ui, meta: Meta) {
    this.r = o.renderer;
    this.canvas = o.canvas;
    this.kv = o.kv;
    this.sound = o.sound;
    this.ui = ui;
    this.scene = scene;
    this.meta = meta;
    this.fast = o.params.get('fast') === '1';
    this.ready = new Promise((res) => (this.readyResolve = res));
    scene.onLand = () => {
      this.shake = Math.max(this.shake, 0.0025);
    };
  }

  static async create(o: GameOptions): Promise<Game> {
    const r = o.renderer;
    const scene = TableScene.create(r);
    const ui = createUi({ measure: createCanvasMeasure(new OffscreenCanvas(8, 8).getContext('2d')!), glyphs: '0123456789%$+-/ ', sprites: {} });
    const seedParam = o.params.get('seed');
    const seed = seedParam !== null ? Number(seedParam) >>> 0 : (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
    const saved = o.params.get('fresh') === '1' ? null : parseMeta(o.kv.getItem(SAVE_KEY));
    const game = new Game(o, scene, ui, saved ?? createMeta(seed));
    // 牌面的贴图先画好：免得第一次翻到时卡一下
    scene.prewarm(LOOT_LIST.map((l) => ({ id: l.id, loot: true, up: false, broken: false })));
    game.attachInput();
    game.layout();
    r.warm();
    await r.ready();
    return game;
  }

  get locked(): boolean {
    return this.time < this.lockUntil;
  }

  // ───────────────────────── 帧 ─────────────────────────

  /** 每帧调一次（now：毫秒） */
  frame(now: number): void {
    const dt = this.last === 0 ? 1 / 60 : Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const step = this.fast ? dt * 20 : dt;
    this.time += step;
    this.layout();
    // 时间线
    for (let guard = 0; guard < 64; guard++) {
      const i = this.queue.findIndex((q) => q.at <= this.time);
      if (i < 0) break;
      const q = this.queue.splice(i, 1)[0]!;
      q.fn();
    }
    // 时间线放完、能操作了：按钮要从灰的变回来
    const locked = this.locked;
    if (locked !== this.wasLocked) {
      this.wasLocked = locked;
      this.dirty = true;
    }
    if (this.toast !== null && this.time >= this.toastUntil) {
      this.toast = null;
      this.dirty = true;
    }
    this.scene.update(step);
    // 条跟着目标走
    const k = Math.min(1, step * 12);
    const c = this.cells;
    const t = this.target;
    if (Math.abs(c.noise.value - t.noise) > 1e-4) c.noise.set(c.noise.value + (t.noise - c.noise.value) * k);
    if (Math.abs(c.progress.value - t.progress) > 1e-4) c.progress.set(c.progress.value + (t.progress - c.progress.value) * k);
    if (Math.abs(c.progressTrail.value - t.trail) > 1e-4) c.progressTrail.set(c.progressTrail.value + (t.trail - c.progressTrail.value) * k);
    if (c.pop.value > 1) c.pop.set(Math.max(1, c.pop.value - step * 1.6));
    if (this.dirty) {
      this.dirty = false;
      this.refresh();
    }
    this.ui.update(step, this.time);
    // 震屏
    this.shake *= Math.exp(-step * 9);
    if (this.shake < 1e-4) this.shake = 0;
    this.r.camera.shake[0] = (Math.random() - 0.5) * 2 * this.shake;
    this.r.camera.shake[1] = (Math.random() - 0.5) * 2 * this.shake;
    this.r.camera.update(this.cssW / Math.max(1, this.cssH));
    this.r.ui.submit(this.ui.draw());
    this.r.updateFx(dt);
    this.r.render(this.time);
    if (++this.frames === 4) this.readyResolve?.();
  }

  private layout(): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w === this.cssW && h === this.cssH) return;
    this.cssW = w;
    this.cssH = h;
    // 设计尺寸 1600 × 900：按较紧的那一边缩
    const scale = Math.max(0.5, Math.min(2, Math.min(w / 1600, h / 900)));
    this.ui.resize(w, h, scale);
    // 视场角是竖着算的：窗口比 16:9 窄的时候把相机拉远，台子两头才不会钻到两边的面板底下
    this.r.camera.distance = CAMERA_DISTANCE * Math.max(1, 16 / 9 / (w / Math.max(1, h)));
    this.dirty = true;
  }

  /** 状态变了：算条的目标、同步台面上那两摞、重建界面树 */
  private refresh(): void {
    const s = this.raid;
    const t = this.target;
    if (s !== null && s.room !== null && (s.phase === 'room' || s.phase === 'escape')) {
      const cap = capNow(s);
      const ratio = s.turn.noise / Math.max(1, cap);
      t.noise = Math.min(1, ratio);
      this.cells.noiseColor.set(riskColor(ratio >= 1 ? 1 : ratio * 0.75));
      t.progress = Math.min(1, s.room.progress / Math.max(1, s.room.spec.need));
      t.trail = Math.min(1, (s.room.progress + s.turn.gain) / Math.max(1, s.room.spec.need));
      this.scene.setTension(Math.max(ratio, nextBustChance(s)));
    } else {
      t.noise = 0;
      t.progress = 0;
      t.trail = 0;
      this.scene.setTension(0);
    }
    this.syncPiles();
    this.ui.render(buildHud(this));
  }

  private syncPiles(): void {
    const s = this.raid;
    if (s === null || this.screen === 'hideout') {
      this.scene.setPiles(0, 0);
      this.scene.showPeek(null);
      this.scene.setHeat(0);
      return;
    }
    this.scene.setPiles(s.draw.length, s.discard.length);
    this.scene.setHeat(s.outcome === 'extracted' ? 0 : s.heat);
    const inTurn = s.phase === 'room' || s.phase === 'escape';
    this.scene.showPeek(inTurn && s.revealed > 0 && s.draw.length > 0 ? keyOf(cardOf(s, s.draw[s.draw.length - 1]!)) : null);
  }

  private say(text: string, color: Rgba = C.ink, seconds = 1.6): void {
    this.toast = { text, color };
    this.toastUntil = this.time + seconds;
    this.dirty = true;
  }

  private at(delay: number, fn: () => void): void {
    this.queue.push({ at: this.time + delay, fn });
  }

  // ───────────────────────── 操作 ─────────────────────────

  /** 界面、键盘、调试接口都走这里。返回这一步做没做成 */
  act(name: string, arg?: number | string): boolean {
    if (this.locked) return false;
    this.sound.unlock();
    try {
      return this.dispatch(name, arg);
    } catch (e) {
      if (!(e instanceof RuleError)) throw e;
      this.sound.deny();
      this.say(e.message, C.orange, 1.2);
      return false;
    }
  }

  private dispatch(name: string, arg?: number | string): boolean {
    const s = this.raid;
    const n = typeof arg === 'number' ? arg : Number(arg ?? 0);
    if (this.screen === 'hideout') return this.hideout(name, arg);
    if (this.screen === 'debrief') {
      if (name !== 'home') return false;
      this.sound.click();
      this.raid = null;
      this.settlement = null;
      this.screen = 'hideout';
      this.scene.clearRow();
      this.dirty = true;
      return true;
    }
    if (s === null) return false;
    switch (name) {
      case 'route':
        this.sound.click();
        return this.play(chooseRoute(s, n));
      case 'extract':
        this.sound.click();
        return this.play(extract(s));
      case 'abort':
        if (s.cleared < 1) return false;
        return this.play(abortRoom(s));
      case 'flip':
        return this.play(flip(s));
      case 'bank':
        if (s.row.length === 0) return false;
        return this.play(bank(s));
      case 'gadget':
        return this.play(useGadget(s, String(arg) as GadgetId));
      case 'drop':
        return this.play(dropLast(s));
      case 'pending':
        return this.play(resolvePending(s, n < 0 ? null : n));
      case 'take':
        return this.play(takeLoot(s, n));
      case 'skip':
        this.sound.click();
        return this.play(skipLoot(s, n));
      case 'draft':
        return this.play(draftCard(s, n));
      case 'insure':
        this.sound.click();
        return this.play(toggleInsure(s, n));
      case 'proceed':
        this.sound.click();
        return this.play(proceed(s));
      default:
        return false;
    }
  }

  private hideout(name: string, arg?: number | string): boolean {
    const m = this.meta;
    const n = typeof arg === 'number' ? arg : Number(arg ?? 0);
    let res: MetaResult | null = null;
    switch (name) {
      case 'start': {
        this.sound.click();
        const s = startRaid(m);
        this.raid = s;
        this.screen = 'raid';
        this.scene.clearRow();
        this.scene.prewarm(s.cards.map(keyOf));
        this.save();
        this.dirty = true;
        return true;
      }
      case 'buy':
        res = buyCard(m, n);
        break;
      case 'reroll':
        res = rerollMarket(m);
        break;
      case 'upgrade':
        res = upgradeCard(m, n);
        break;
      case 'loadout':
        res = toggleLoadout(m, n);
        break;
      case 'buySafe':
        res = buySafeSlot(m);
        break;
      case 'buyGear':
        res = buyGearSlot(m);
        break;
      case 'buyGadget':
        res = buyGadget(m, String(arg) as GadgetId);
        break;
      default:
        return false;
    }
    if (!res.ok) {
      this.sound.deny();
      this.say(res.why, C.orange, 1.2);
      return false;
    }
    if (name === 'loadout') this.sound.click();
    else this.sound.cash();
    this.save();
    this.dirty = true;
    return true;
  }

  private save(): void {
    try {
      this.kv.setItem(SAVE_KEY, JSON.stringify(this.meta));
    } catch {
      // 存不了（隐私模式、配额满了）：这一局照玩
    }
  }

  /** 把内核这一步的事件排成时间线 */
  private play(ev: RaidEvent[]): boolean {
    const s = this.raid!;
    let d = 0;
    let sawFlip = false;
    for (const e of ev) {
      switch (e.t) {
        case 'enter':
          this.scene.clearRow();
          this.say(e.room.rest ? t('通风管道：喘口气') : t('潜入：{room}', { room: t(e.room.name) }), C.cyan);
          break;
        case 'shuffle':
          this.at(d, () => this.sound.shuffle());
          break;
        case 'flip': {
          const c = cardOf(s, e.uid);
          const key = keyOf(c);
          // 易碎的那张如果这一步里碎了，飞过去时还是完整的样子
          key.broken = false;
          sawFlip = true;
          this.at(d, () => {
            this.scene.flipCard(e.uid, key);
            this.sound.flip();
          });
          d += FLIP_SECONDS;
          this.at(d, () => {
            this.sound.land(e.noiseDelta, e.noise / Math.max(1, e.cap), c.loot);
            if (c.loot) this.scene.flash([1, 0.25, 0.15], 2.2, 0.22);
            else if (e.noiseDelta >= 3) this.scene.flash([1, 0.6, 0.2], 1.6, 0.18);
            if (e.noiseDelta >= 3 || c.loot) this.shake = Math.max(this.shake, 0.006);
            // 数字跟着牌落地鼓一下：加的噪音越多鼓得越大
            this.cells.pop.set(1.12 + Math.max(0, e.noiseDelta) * 0.07);
            this.dirty = true;
          });
          d += 0.04;
          break;
        }
        case 'peek':
          this.at(d, () => (this.dirty = true));
          break;
        case 'appraise':
          this.at(d, () => this.say(t('鉴定：{name} 售价 +{pct}%', { name: t(lootDef(cardOf(s, e.uid).id).name), pct: e.pct }), C.gold));
          break;
        case 'pending':
          break;
        case 'sacrifice':
          if (e.uid !== null) {
            const uid = e.uid;
            this.at(d, () => {
              this.scene.tossCard(uid);
              this.scene.sparks([1, 0.7, 0.2], 26);
              this.sound.drop();
            });
            d += 0.2;
          }
          break;
        case 'drop':
          this.at(d, () => {
            this.scene.tossCard(e.uid);
            this.sound.drop();
            this.say(t('割肉：丢掉了 ${value}', { value: e.value }), C.orange, 1.1);
          });
          d += 0.2;
          break;
        case 'bust':
          this.at(d, () => {
            this.scene.bustRow();
            this.scene.flash([1, 0.12, 0.08], 4.5, 0.5);
            this.scene.sparks([1, 0.25, 0.1], 60);
            this.shake = Math.max(this.shake, 0.02);
            this.sound.bust();
            this.say(e.shielded ? t('爆牌！烟雾弹保住了进度') : e.lost > 0 ? t('爆牌！这回合的 {lost} 白干了', { lost: e.lost }) : t('爆牌！'), C.red, 1.7);
            this.dirty = true;
          });
          d += 0.85;
          break;
        case 'bank':
          this.at(d, () => {
            this.scene.bankRow();
            if (e.gain > 0) this.scene.sparks([1, 0.8, 0.3], Math.min(40, 8 + e.gain * 2));
            this.sound.bank(e.gain);
            this.dirty = true;
          });
          d += 0.4;
          break;
        case 'heat':
          this.at(d, () => {
            this.sound.heat(e.delta > 0);
            if (e.delta > 0) {
              this.shake = Math.max(this.shake, 0.01);
              this.scene.flash([1, 0.1, 0.05], 3, 0.4);
              this.say(e.why === 'overtime' ? t('超时！警戒 +{delta}', { delta: e.delta }) : t('进门就响：警戒 +{delta}', { delta: e.delta }), C.red, 1.5);
            } else this.say(t('风头过去了一点：警戒 −1'), C.green, 1.4);
            this.dirty = true;
          });
          d += 0.35;
          break;
        case 'cleared':
          this.at(d, () => {
            this.sound.cleared();
            this.scene.sparks([1, 0.85, 0.35], 70);
            this.scene.flash([1, 0.8, 0.4], 3, 0.4);
            this.say(e.cash > 0 ? t('得手！手脚快，顺手摸了 ${cash}', { cash: e.cash }) : t('得手！'), C.gold, 1.8);
            this.dirty = true;
          });
          d += 0.5;
          break;
        case 'gadget':
          this.sound.gadget();
          break;
        case 'take': {
          const c = cardOf(s, e.uid);
          this.sound.take(lootDef(c.id).noise >= 3);
          this.scene.flyToDeck(keyOf(c), [0, 1.2, 1.2]);
          break;
        }
        case 'draft':
          this.sound.cash();
          this.scene.prewarm([keyOf(cardOf(s, e.uid))]);
          break;
        case 'escape':
          this.scene.clearRow();
          this.say(t('奔逃！跑够 {need} 步', { need: e.need }), C.orange, 1.8);
          break;
        case 'extracted':
          this.at(d, () => {
            this.sound.extracted();
            this.scene.sparks([0.5, 1, 0.6], 80);
            this.finish();
          });
          d += 0.3;
          break;
        case 'caught':
          this.at(d, () => {
            this.sound.caught();
            this.shake = Math.max(this.shake, 0.03);
            this.scene.flash([1, 0.05, 0.03], 6, 0.9);
            this.finish();
          });
          d += 0.3;
          break;
      }
    }
    // 没翻牌的操作（选路、分赃、手法）界面马上刷新；翻牌的等牌落地
    if (!sawFlip) this.dirty = true;
    this.at(d, () => (this.dirty = true));
    this.lockUntil = Math.max(this.lockUntil, this.time + d + 0.02);
    return true;
  }

  /** 这一趟结束：结算进仓库、存档、出结算面板 */
  private finish(): void {
    const s = this.raid;
    if (s === null || this.settlement !== null) return;
    this.settlement = settleRaid(this.meta, s);
    this.save();
    this.screen = 'debrief';
    this.scene.clearRow();
    this.dirty = true;
  }

  // ───────────────────────── 输入 ─────────────────────────

  private attachInput(): void {
    const c = this.canvas;
    const device = (e: PointerEvent): 'mouse' | 'touch' | 'pen' => (e.pointerType === 'touch' ? 'touch' : e.pointerType === 'pen' ? 'pen' : 'mouse');
    const pos = (e: PointerEvent | WheelEvent): [number, number] => {
      const r = c.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    c.addEventListener('pointerdown', (e) => {
      this.sound.unlock();
      const [x, y] = pos(e);
      try {
        c.setPointerCapture(e.pointerId);
      } catch {
        // 合成的事件没有活动指针：不捕获也行
      }
      this.ui.pointer({ type: 'down', id: e.pointerId, x, y, device: device(e), time: this.time });
      e.preventDefault();
    });
    c.addEventListener('pointermove', (e) => {
      const [x, y] = pos(e);
      this.ui.pointer({ type: 'move', id: e.pointerId, x, y, device: device(e), time: this.time });
    });
    const up = (type: 'up' | 'cancel') => (e: PointerEvent) => {
      const [x, y] = pos(e);
      this.ui.pointer({ type, id: e.pointerId, x, y, device: device(e), time: this.time });
    };
    c.addEventListener('pointerup', up('up'));
    c.addEventListener('pointercancel', up('cancel'));
    c.addEventListener('pointerleave', (e) => this.ui.pointer({ type: 'move', id: e.pointerId, x: -1e4, y: -1e4, device: 'mouse', time: this.time }));
    c.addEventListener(
      'wheel',
      (e) => {
        const [x, y] = pos(e);
        if (this.ui.wheel(x, y, e.deltaY)) e.preventDefault();
      },
      { passive: false },
    );
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      const s = this.raid;
      const inTurn = this.screen === 'raid' && s !== null && (s.phase === 'room' || s.phase === 'escape') && s.pending === null;
      if (e.code === 'Space') {
        if (inTurn) this.act('flip');
        e.preventDefault();
      } else if (e.code === 'Enter' || e.code === 'NumpadEnter') {
        if (this.screen === 'hideout') this.act('start');
        else if (this.screen === 'debrief') this.act('home');
        else if (inTurn) this.act('bank');
      } else if (inTurn && e.code === 'Digit1') this.act('gadget', 'peek');
      else if (inTurn && e.code === 'Digit2') this.act('gadget', 'bury');
      else if (inTurn && e.code === 'Digit3') this.act('gadget', 'muffle');
      else if (inTurn && e.code === 'KeyD') this.act('drop');
      else if (e.code === 'KeyM') {
        this.sound.unlock();
        const muted = this.sound.toggleMute();
        this.say(muted ? t('静音') : t('声音开'), C.inkSoft, 0.9);
      }
    });
  }

  // ───────────────────────── 调试 ─────────────────────────

  api(): GameApi {
    return {
      state: () => {
        const s = this.raid;
        return {
          screen: this.screen,
          locked: this.locked,
          cash: this.meta.cash,
          raidNum: this.meta.raidNum,
          stash: this.meta.stash.length,
          phase: s?.phase ?? null,
          outcome: s?.outcome ?? null,
          heat: s?.heat ?? 0,
          tier: s?.tier ?? 0,
          cleared: s?.cleared ?? 0,
          noise: s?.turn.noise ?? 0,
          cap: s !== null && s.room !== null ? capNow(s) : 0,
          gain: s?.turn.gain ?? 0,
          progress: s?.room?.progress ?? 0,
          need: s?.room?.spec.need ?? 0,
          turns: s?.room?.turns ?? 0,
          row: s?.row.length ?? 0,
          draw: s?.draw.length ?? 0,
          pending: s?.pending?.t ?? null,
          bust: s !== null ? nextBustChance(s) : 0,
          deckBust: s !== null ? deckBustRate(s, PREVIEW_FLIPS) : 0,
          bag: s !== null ? bagValue(s) : 0,
          busts: s?.stats.busts ?? 0,
          toast: this.toast?.text ?? null,
          settlement: this.settlement,
        };
      },
      act: (name, arg) => this.act(name, arg),
      busy: () => this.locked || this.queue.length > 0,
      find: (id) => this.ui.find(id),
      raid: () => this.raid,
      meta: () => this.meta,
      cheat: {
        cash: (n) => {
          this.meta.cash += n;
          this.dirty = true;
        },
        heat: (n) => {
          if (this.raid !== null) this.raid.heat = n;
          this.dirty = true;
        },
        stack: (ids) => {
          const s = this.raid;
          if (s === null) return false;
          const pool = [...s.draw];
          const top: number[] = [];
          for (const id of ids) {
            const i = pool.findIndex((u) => cardOf(s, u).id === id);
            if (i < 0) return false;
            top.push(pool.splice(i, 1)[0]!);
          }
          s.draw = [...pool, ...top.reverse()];
          s.revealed = 0;
          this.dirty = true;
          return true;
        },
        almost: (left) => {
          const s = this.raid;
          if (s?.room == null) return;
          s.room.progress = Math.max(0, s.room.spec.need - left);
          this.dirty = true;
        },
      },
    };
  }
}

/** 牌名（调试输出用） */
export function nameOf(id: string): string {
  try {
    return cardDef(id).name;
  } catch {
    return lootDef(id).name;
  }
}

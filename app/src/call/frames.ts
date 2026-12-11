// 통화 창 화면 공유 미리보기(0.7.2, 본 창에서 돈다).
// 영상 트랙은 본 창(LiveKit 연결이 있는 웹뷰)에만 있어 다른 창으로 넘길 수 없다.
// 그래서 본 창이 숨은 <video>에 붙여 캔버스로 그린 다음 JPEG 그림으로 줄여 통화 창에 보낸다.
// - 작은 미리보기: 1초에 한 장, 가로 320px.
// - 크게 보는 화면(통화 창이 고른 것 하나): 1초에 6장, 가로 1280px.
// - 통화 창이 숨었거나 접혀 있으면 그리지 않는다(CallHost가 멈춘다).
import type { ScreenShare } from '../chat/voice';

export const THUMB = { width: 320, everyMs: 1000, quality: 0.6 };
export const BIG = { width: 1280, everyMs: 166, quality: 0.72 };

export type FrameSink = (id: string, url: string, big: boolean) => void;

interface Slot {
  share: ScreenShare;
  video: HTMLVideoElement;
  last: number;
}

/** 그릴 크기: 가로를 max까지 줄이고 비율을 지킨다 */
export function fitSize(w: number, h: number, max: number): { w: number; h: number } {
  if (!w || !h) return { w: 0, h: 0 };
  const k = Math.min(1, max / w);
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

export class ScreenFrames {
  private slots = new Map<string, Slot>();
  private big: string | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private canvas: HTMLCanvasElement | null = null;

  constructor(private sink: FrameSink, private now: () => number = () => performance.now()) {}

  /** 지금 보이는 화면 공유 목록과 크게 볼 화면. running=false면 멈춘다 */
  update(screens: ScreenShare[], big: string | null, running: boolean): void {
    this.big = big;
    const want = new Map(running ? screens.map((s) => [s.id, s] as const) : []);
    for (const [id, slot] of this.slots) {
      if (want.get(id) === slot.share) continue;
      slot.share.detach(slot.video);
      slot.video.remove();
      this.slots.delete(id);
    }
    for (const [id, share] of want) {
      if (this.slots.has(id)) continue;
      const video = document.createElement('video');
      video.muted = true;
      video.autoplay = true;
      video.playsInline = true;
      video.hidden = true;
      video.dataset.callFrame = id;
      document.body.appendChild(video);
      share.attach(video);
      void video.play?.()?.catch?.(() => {});
      this.slots.set(id, { share, video, last: -Infinity });
    }
    if (this.slots.size && !this.timer) this.timer = setInterval(() => this.tick(), BIG.everyMs);
    if (!this.slots.size && this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  /** 지금 그릴 차례인 화면을 그린다(시험에서 바로 부른다) */
  tick(): void {
    const t = this.now();
    for (const [id, slot] of this.slots) {
      const isBig = id === this.big;
      const spec = isBig ? BIG : THUMB;
      if (t - slot.last < spec.everyMs - 5) continue;
      const url = this.draw(slot.video, spec.width, spec.quality);
      if (!url) continue;
      slot.last = t;
      this.sink(id, url, isBig);
    }
  }

  private draw(v: HTMLVideoElement, max: number, quality: number): string | null {
    const { w, h } = fitSize(v.videoWidth, v.videoHeight, max);
    if (!w) return null;
    const c = (this.canvas ??= document.createElement('canvas'));
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    if (!g) return null;
    try {
      g.drawImage(v, 0, 0, w, h);
      return c.toDataURL('image/jpeg', quality);
    } catch {
      return null;
    }
  }

  dispose(): void {
    this.update([], null, false);
  }
}

/** 팝아웃(0.7.2): 본 창이 새 창을 열어 진짜 영상을 붙인다. 열지 못하면 null. 돌려준 close로 닫는다(공유가 끝났을 때) */
export function openScreenPopout(share: ScreenShare, title: string): { closed(): boolean; close(): void } | null {
  const w = window.open('', `folio-screen-${share.id}`, 'width=1100,height=680,resizable=yes');
  if (!w) return null;
  w.document.title = title;
  const st = w.document.createElement('style');
  st.textContent = 'html,body{margin:0;height:100%;background:#000}video{width:100%;height:100%;object-fit:contain;display:block}';
  w.document.head.appendChild(st);
  w.document.body.replaceChildren();
  const v = w.document.createElement('video');
  v.autoplay = true;
  v.playsInline = true;
  v.muted = true;
  w.document.body.appendChild(v);
  share.attach(v);
  const t = setInterval(() => {
    if (!w.closed) return;
    clearInterval(t);
    share.detach(v);
  }, 1000);
  w.focus();
  return { closed: () => w.closed, close: () => { clearInterval(t); share.detach(v); w.close(); } };
}

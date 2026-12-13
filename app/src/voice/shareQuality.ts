// 화면 공유 화질: 공유를 시작할 때 고른다. 고른 값은 이 PC에 남아 다음에도 그대로 쓴다.
// 서버 PC는 보내는 양 × 보는 사람만큼 내보내므로 프리셋마다 비트레이트 상한이 있다.
// - 일반(기본): 이 기능이 생기기 전과 같다(1080p·15fps·2.5Mbps).
// - 글자 선명하게: 해상도를 올리는 대신 초당 장수를 줄여 상한은 일반과 같다.
// - 움직임 부드럽게: 720p·60fps. 장수가 4배라 상한을 4Mbps로 막는다.
export type ShareQuality = 'text' | 'normal' | 'motion';

export interface SharePreset {
  id: ShareQuality;
  label: string;
  /** 언제 고르는가 */
  hint: string;
  width: number;
  height: number;
  fps: number;
  /** 비트레이트 상한(bps) */
  maxBitrate: number;
  contentHint: 'text' | 'detail' | 'motion';
  /** 회선이나 CPU가 모자랄 때 지킬 것. 없으면 LiveKit 기본 */
  keep?: 'maintain-resolution' | 'maintain-framerate';
}

export const SHARE_PRESETS: readonly SharePreset[] = [
  { id: 'text', label: '글자 선명하게', hint: '코드, 블루프린트, 문서', width: 2560, height: 1440, fps: 8, maxBitrate: 2_500_000, contentHint: 'text', keep: 'maintain-resolution' },
  { id: 'normal', label: '일반', hint: '에디터 작업, 회의', width: 1920, height: 1080, fps: 15, maxBitrate: 2_500_000, contentHint: 'detail' },
  { id: 'motion', label: '움직임 부드럽게', hint: '게임 플레이, 애니메이션, VFX', width: 1280, height: 720, fps: 60, maxBitrate: 4_000_000, contentHint: 'motion', keep: 'maintain-framerate' },
];

export const DEFAULT_SHARE_QUALITY: ShareQuality = 'normal';

export const isShareQuality = (v: unknown): v is ShareQuality => SHARE_PRESETS.some((p) => p.id === v);

export const sharePreset = (id: ShareQuality): SharePreset => SHARE_PRESETS.find((p) => p.id === id) ?? SHARE_PRESETS[1]!;

/** 예: 1440p · 초당 8장 · 최대 2.5Mbps */
export const presetSpec = (p: SharePreset): string => `${p.height}p · 초당 ${p.fps}장 · 최대 ${p.maxBitrate / 1_000_000}Mbps`;

/** getDisplayMedia 영상 조건. 화면이 더 작으면 원본 크기 그대로다 */
export const captureVideo = (p: SharePreset): MediaTrackConstraints => ({
  width: { max: p.width }, height: { max: p.height }, frameRate: { ideal: p.fps, max: p.fps },
});

/** LiveKit 발행 조건 */
export const publishVideo = (p: SharePreset) => ({
  screenShareEncoding: { maxBitrate: p.maxBitrate, maxFramerate: p.fps, priority: 'medium' as const },
  simulcast: false,
  ...(p.keep ? { degradationPreference: p.keep } : {}),
});

import pretendardWoff2Url from '@fontsource-variable/pretendard/files/pretendard-latin-wght-normal.woff2?url';

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string | string[];
  }
}

export const HANGUL_UNICODE_RANGE =
  'U+1100-11FF, U+3130-318F, U+A960-A97F, U+AC00-D7A3, U+D7B0-D7FF';

export const CANVAS_FONT_VERSION = 'pretendard-5.2.2';

const TARGET_FAMILIES = [
  { family: 'Pretendard Variable', unicodeRange: undefined, weight: '45 920' },
  { family: 'Nunito', unicodeRange: HANGUL_UNICODE_RANGE, weight: '400 700' },
  { family: 'Excalifont', unicodeRange: HANGUL_UNICODE_RANGE, weight: '400 700' },
  { family: 'Comic Shanns', unicodeRange: HANGUL_UNICODE_RANGE, weight: '400 700' },
  { family: 'Liberation Sans', unicodeRange: HANGUL_UNICODE_RANGE, weight: '400 700' },
] as const;

let registered = false;
let loadPromise: Promise<FontFace[]> | null = null;

export function configureExcalidrawAssets(): void {
  if (typeof window !== 'undefined') {
    window.EXCALIDRAW_ASSET_PATH = '/excalidraw-assets/';
  }
}

export function getLocalPretendardUrl(): string {
  return pretendardWoff2Url;
}

export async function ensureKoreanFontsLoaded(): Promise<FontFace[]> {
  if (typeof document === 'undefined' || typeof FontFace === 'undefined') {
    return [];
  }
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    const faces: FontFace[] = [];
    if (!registered) {
      for (const spec of TARGET_FAMILIES) {
        const descriptors: FontFaceDescriptors = {
          style: 'normal',
          weight: spec.weight,
          display: 'swap',
        };
        if (spec.unicodeRange) {
          descriptors.unicodeRange = spec.unicodeRange;
        }
        const face = new FontFace(
          spec.family,
          `url(${pretendardWoff2Url}) format("woff2")`,
          descriptors,
        );
        document.fonts.add(face);
        faces.push(face);
      }
      registered = true;
    }

    await Promise.all(faces.map((f) => f.load()));
    await Promise.all([
      document.fonts.load('500 20px Nunito', '한글기획서테스트'),
      document.fonts.load('400 20px "Pretendard Variable"', '한글기획서테스트'),
    ]);
    return faces;
  })();

  return loadPromise;
}

let cachedPretendardDataUrl: string | null = null;

export async function getPretendardDataUrl(): Promise<string> {
  if (cachedPretendardDataUrl) return cachedPretendardDataUrl;
  const res = await fetch(pretendardWoff2Url);
  if (!res.ok) throw new Error(`Pretendard woff2 fetch failed: ${res.status}`);
  const buf = await res.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  cachedPretendardDataUrl = `data:font/woff2;base64,${btoa(binary)}`;
  return cachedPretendardDataUrl;
}

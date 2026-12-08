import './initExcalidrawAssets';
import { exportToBlob, exportToSvg } from '@excalidraw/excalidraw';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { AppState, BinaryFiles } from '@excalidraw/excalidraw/types';
import { ensureKoreanFontsLoaded, getPretendardDataUrl, HANGUL_UNICODE_RANGE } from './canvasFonts';

export interface SvgExportResult {
  svgElement: SVGSVGElement;
  svgString: string;
  byteLength: number;
  hasKoreanFontFace: boolean;
}

export async function exportSceneToSvg(
  elements: readonly ExcalidrawElement[],
  appState: Partial<AppState>,
  files: BinaryFiles,
  options: { embedKoreanFont?: boolean; skipInliningFonts?: boolean; inlineForDom?: boolean } = {},
): Promise<SvgExportResult> {
  await ensureKoreanFontsLoaded();
  // PoC 권고: 엄격한 CSP(script-src 'self', unsafe-eval 금지)에서 harfbuzz worker/eval을 막기 위해 skipInliningFonts: true 고정
  const skipInliningFonts = options.skipInliningFonts ?? true;

  const svgElement = await exportToSvg({
    elements,
    appState: {
      exportWithDarkMode: appState.theme === 'dark',
      exportBackground: true,
      viewBackgroundColor: appState.viewBackgroundColor ?? '#ffffff',
      ...appState,
    },
    files,
    exportPadding: 16,
    skipInliningFonts: skipInliningFonts ? true : undefined,
  });

  const hasKoreanText = elements.some(
    (el) =>
      !el.isDeleted &&
      ((el.type === 'text' && /[\uAC00-\uD7A3\u1100-\u11FF\u3130-\u318F]/.test(el.text)) ||
        (el.type === 'frame' && el.name && /[\uAC00-\uD7A3\u1100-\u11FF\u3130-\u318F]/.test(el.name))),
  );

  let hasKoreanFontFace = false;
  if (hasKoreanText && options.embedKoreanFont !== false) {
    const styleEl = svgElement.querySelector('style.style-fonts');
    if (styleEl) {
      if (options.inlineForDom) {
        hasKoreanFontFace = true;
      } else {
        const dataUrl = await getPretendardDataUrl();
        const rule = `@font-face { font-family: "Nunito"; src: url("${dataUrl}") format("woff2"); font-weight: 400 700; unicode-range: ${HANGUL_UNICODE_RANGE}; }`;
        styleEl.appendChild(document.createTextNode(`\n${rule}\n`));
        hasKoreanFontFace = true;
      }
    }
  }

  const serializer = new XMLSerializer();
  const svgString = serializer.serializeToString(svgElement);
  return {
    svgElement,
    svgString,
    byteLength: new TextEncoder().encode(svgString).byteLength,
    hasKoreanFontFace,
  };
}

export async function exportSceneToPngBlob(
  elements: readonly ExcalidrawElement[],
  appState: Partial<AppState>,
  files: BinaryFiles,
  maxWidthOrHeight?: number,
): Promise<Blob> {
  await ensureKoreanFontsLoaded();
  return exportToBlob({
    elements,
    appState: {
      exportWithDarkMode: appState.theme === 'dark',
      exportBackground: true,
      viewBackgroundColor: appState.viewBackgroundColor ?? '#ffffff',
      ...appState,
    },
    files,
    mimeType: 'image/png',
    exportPadding: 16,
    maxWidthOrHeight,
  });
}

export async function printSceneViaBlob(
  elements: readonly ExcalidrawElement[],
  appState: Partial<AppState>,
  files: BinaryFiles,
): Promise<{ blobUrl: string; byteLength: number }> {
  const blob = await exportSceneToPngBlob(elements, appState, files);
  const blobUrl = URL.createObjectURL(blob);
  return { blobUrl, byteLength: blob.size };
}

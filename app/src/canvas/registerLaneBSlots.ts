import { kindOptions } from '../components/CreateDocumentModal';
import { embedRenderers } from '../components/MarkdownView';
import { createEmptyCanvasJson, createWireframeCanvasJson } from './canvasCodec';
import { mountCanvasEmbed } from './CanvasThumbnailRenderer';

let registered = false;

export function registerLaneBSlots() {
  if (registered) return;
  registered = true;

  // CreateDocumentModal.kindOptions (DESIGN-v2 8.6): 빈 캔버스 + UI 와이어프레임
  if (!kindOptions.some((o) => o.id === 'canvas-empty')) {
    kindOptions.push(
      {
        id: 'canvas-empty',
        label: '빈 캔버스',
        kind: 'canvas',
        initialTitle: '새 캔버스',
        initialContent: () => createEmptyCanvasJson(),
      },
      {
        id: 'canvas-wireframe',
        label: 'UI 와이어프레임',
        kind: 'canvas',
        initialTitle: 'UI 와이어프레임',
        initialContent: () => createWireframeCanvasJson(),
      },
    );
  }

  // MarkdownView.embedRenderers (DESIGN-v2 8.5): DOC-n / DOC-n@vk 캔버스 지연 썸네일 카드
  embedRenderers.push({
    matches: (target) => target.kind === 'doc',
    mount: (anchor, target) => {
      if (target.kind !== 'doc') return;
      return mountCanvasEmbed(anchor, target.id, target.version);
    },
  });
}

registerLaneBSlots();

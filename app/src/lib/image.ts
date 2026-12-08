// 첨부 이미지 준비: 긴 변 2000px로 줄이고 WebP로 변환 (GIF·PDF는 그대로). DESIGN 7.3
export const IMAGE_LIMIT = 5 * 1024 * 1024;
export const FILE_LIMIT = 10 * 1024 * 1024;
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf' };

export async function prepareUpload(file: File): Promise<{ blob: Blob; ext: string; mime: string }> {
  if (!EXT[file.type]) throw new Error('이미지(PNG·JPEG·WebP·GIF)와 PDF만 첨부할 수 있습니다. 큰 파일은 사내 드라이브 링크를 본문에 적으세요.');
  if (file.type === 'image/gif' || file.type === 'application/pdf') {
    if (file.size > FILE_LIMIT) throw new Error('10MB를 넘는 파일은 첨부할 수 없습니다.');
    return { blob: file, ext: EXT[file.type], mime: file.type };
  }
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/webp', 0.86));
  if (!blob) throw new Error('이미지를 변환하지 못했습니다.');
  if (blob.size > IMAGE_LIMIT) throw new Error('줄인 뒤에도 5MB를 넘습니다. 이미지를 잘라서 올리세요.');
  return { blob, ext: 'webp', mime: 'image/webp' };
}

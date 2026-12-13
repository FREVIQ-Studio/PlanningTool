// 새 앱이 옛 Folio 서버에 붙었을 때: 서버에 아직 없는 함수·뷰면 그 기능만 안내한다
const MISSING = new Set(['PGRST202', 'PGRST205', '42883', '42P01']);
export function missingServerFeature(error: unknown): boolean {
  return MISSING.has((error as { code?: string } | null)?.code ?? '');
}

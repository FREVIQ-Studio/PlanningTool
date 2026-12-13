// 업데이트(Tauri updater) 빌드·배포 도우미. 비밀 키는 환경 변수로만 받고 출력하지 않는다.
export const RELEASE_REPO = 'FREVIQ-Studio/PlanningTool';

// 공개 키(tauri.conf.json)와 서명 키(환경 변수)가 모두 있을 때만 업데이트 파일(.sig)을 만든다.
export function updaterBuildConfig(conf, env) {
  const pubkey = String(conf?.plugins?.updater?.pubkey ?? '').trim();
  const hasKey = !!(env.TAURI_SIGNING_PRIVATE_KEY && String(env.TAURI_SIGNING_PRIVATE_KEY).trim());
  if (!pubkey && hasKey) {
    throw new Error('TAURI_SIGNING_PRIVATE_KEY가 있지만 src-tauri/tauri.conf.json의 plugins.updater.pubkey가 비어 있습니다. 공개 키를 먼저 넣으세요.');
  }
  if (pubkey && !hasKey) {
    return { bundle: null, warning: '경고: 서명 키(TAURI_SIGNING_PRIVATE_KEY)가 없어 업데이트 파일(.sig)을 만들지 않습니다. 이 설치 파일은 업데이트 확인만 하고 배포용 업데이트에는 쓸 수 없습니다.' };
  }
  if (!pubkey) return { bundle: null, warning: '' };
  return { bundle: { createUpdaterArtifacts: true }, warning: '' };
}

// GitHub Releases에 올릴 latest.json. 설치 파일과 같은 릴리스(v<버전>)에 함께 올린다.
// folio_notes: 설치 전 알림의 "바뀌는 점 보기"가 읽는 패치 내역. updater 플러그인은 모르는 칸을 무시한다.
export function latestJson({ version, notes, releases = [], pubDate, installerName, signature, repo = RELEASE_REPO }) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`버전 형식이 올바르지 않습니다: ${version}`);
  if (!signature || /PRIVATE|SECRET/i.test(signature)) throw new Error('서명(.sig) 내용이 올바르지 않습니다.');
  return {
    version,
    notes: notes ?? '',
    pub_date: pubDate,
    folio_notes: releases,
    platforms: {
      'windows-x86_64': {
        signature: signature.trim(),
        url: `https://github.com/${repo}/releases/download/v${version}/${encodeURIComponent(installerName)}`,
      },
    },
  };
}

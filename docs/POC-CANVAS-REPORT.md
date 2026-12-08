# 기획툴 2차 — 캔버스 PoC 게이트 검증 보고서 (DESIGN-v2 8.3)

- 일시: 2026-12-09
- 브랜치: `feature/v2-poc-canvas` (작업 트리 유지, 미커밋)
- 대상 스택: React `19.3.1` + Vite `8.4.2` + TypeScript `7.0.2` + Tauri `2.13.0` (Windows WebView2 / NSIS)
- 검증 패키지(버전 고정):
  - `@excalidraw/excalidraw@0.18.1` (MIT, 2026-04-20 배포 — 2주 이상 경과, `peerDependencies.react: ^17 || ^18 || ^19`)
  - `@fontsource-variable/pretendard@5.2.2` (SIL OFL 1.1, 단일 `pretendard-latin-wght-normal.woff2` 2,057.7 KiB)

## 1. 종합 판정: **조건부 통과 (채택 권고, 설계 8장 보완 4건 반영 필요)**

| # | 검증 항목 | 판정 | 핵심 근거 |
| :-: | --- | :-: | --- |
| 1 | React 19 + Excalidraw 호환 | **통과** | `tsc --noEmit` 오류 0, Vite 8 빌드 608ms, 런타임 콘솔 오류/경고 0. 단, 설치 시 하위 `@radix-ui/react-tabs@1.0.2`의 React 18 peer warning 발생(동작 정상) |
| 2 | 로컬 한글 폰트·IME·내보내기 폭 | **통과** | CDN 요청 0건. Pretendard Variable 로컬 등록 후 IME 조합(`한글 IME 조합 입력\n줄바꿈 테스트`)·재열기·SVG/PNG 폭 오차 **0.4%** (`528.6px` vs `526.4px`, 재열기 드리프트 `0.0px`) |
| 3 | 엄격한 설계 CSP (와일드카드 없음) | **조건부 통과** | `font-src 'self'`, `script-src 'self'`, `img-src 'self' blob: data:`, `worker-src` 불필요 상태에서 **CSP 위반 0건**. 단, **2가지 코드 조치 필수**(아래 3절 참고) |
| 4 | `att:<uuid>` strip/hydrate 및 타문서 붙여넣기 | **통과** | `isDeleted` 제거·미사용 `pt_files` 제거·data URL 차단·복원 왕복 `0.6ms / 0.3ms` (20.9 KiB). 타문서(`DOC-202` → `DOC-101`) 이미지 재업로드 및 `customData.att` 갱신 통과 (Vitest 5건 + E2E 통과) |
| 5 | 5,000 요소 성능·번들·설치 용량·초기 표시 | **주의(설계 수정 필요)** | 5,000 요소 렌더 **124.3ms**로 매우 빠르나, **직렬화 JSON 크기가 2,518.9 KiB(2.46 MiB)**로 8.2절 상한(512 KiB) 초과. 첫 캔버스 마운트 **499.2ms**(내비게이션 포함 **691ms**). NSIS 설치 파일 `+4.60 MiB` (UI 공용 Pretendard 1.96 MiB 제외 시 Excalidraw 순증 **약 +2.64 MiB**) |
| 6 | 실제 Tauri NSIS 빌드 | **통과** | `npx tauri build` (NSIS) 성공 (`6,253,168 B` / `5.96 MiB`), `check-secrets --bundle` 통과(180개 파일), Vitest 4파일 32/32 통과 |

---

## 2. 세부 측정 수치

### 2.1 번들·설치 파일 크기 비교

| 항목 | 기준선 (`main`) | PoC 적용 후 | 증가분 | 비고 |
| --- | ---: | ---: | ---: | --- |
| 메인 초기 JS (`dist/assets/index-*.js`) | 673.96 kB (gzip 201.23 kB) | 675.50 kB (gzip 201.95 kB) | **+1.54 kB** | `React.lazy` 지연 로드로 초기 앱 부팅 영향 없음 |
| Excalidraw 지연 청크 (`PocCanvasPage-*.js` + CSS) | — | 1,110.25 kB + 142.12 kB (gzip 374.1 kB) | +1,252.37 kB | 캔버스 진입 시에만 로드 |
| `dist/` 전체 (비압축) | 675.96 KiB (6개) | 10.43 MiB (178개) | +9.77 MiB | Pretendard 1.96 MiB + Excalidraw 로컬 폰트 429 KiB + Mermaid/KaTeX/로케일 지연 청크 포함 |
| **NSIS 설치 파일 (`PlanningTool_0.1.0_x64-setup.exe`)** | **1,426,441 B (1.36 MiB)** | **6,253,168 B (5.96 MiB)** | **+4.60 MiB** | 16장 공용 Pretendard(~1.96 MiB) 포함 수치. Excalidraw 순증 약 **+2.64 MiB** |

> 참고: Excalidraw 내장 중국어 폰트 `Xiaolai`(12.37 MiB)는 `scripts/copy-excalidraw-assets.mjs`에서 제외했다. 또한 로컬 데스크톱 번들에서는 Pretendard의 92개 동적 서브셋(~2.8 MiB)보다 단일 `pretendard-latin-wght-normal.woff2`(1.96 MiB)가 더 작고 빠르다.

### 2.2 런타임 성능·한글·왕복 실측 (Edge Headless / WebView2 엔진, 엄격 CSP)

- **테스트 CSP**: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`
- **CSP 위반**: **0건** / **외부 CDN 요청**: **0건** / **콘솔 오류·경고**: **0건**
- **첫 캔버스 표시 시간**: 페이지 진입 → API 마운트 **691 ms** (컴포넌트 마운트 **499.2 ms**, 로컬 Pretendard 선로드 **213.9 ms**)
- **8.1 수용 기준 와이어프레임** (1920×1080 프레임, 버튼 12개, 한글 라벨, 이미지 3장, 총 33요소):
  - 로드: **112.8 ms**
  - `strip` 저장: **0.6 ms**, 직렬화 크기 **20,900 B (20.4 KiB)**, data URL 포함 여부 `false`
  - `hydrate` 복원: **0.3 ms**, 이미지 3장 동일 복원
- **한글 IME·줄바꿈·폭 일치**:
  - IME 조합 입력(`Input.imeSetComposition` + `Input.insertText`): `한글 IME 조합 입력\n줄바꿈 테스트` 정상 커밋 (`153.5 × 54 px`)
  - 3줄 한글 문단 폭 측정: 요소 폭 `526.6 px`, Canvas 2D `528.6 px`, SVG `getBBox` `526.4 px` → **오차 0.4%**, 재열기 후 **0.0 px 드리프트**
- **내보내기**:
  - SVG: **81.3 ms**, `2,856,798 B` (단독 파일 열람용 Pretendard woff2 1회 인라인 포함; 인라인 제외 시 수십 KiB)
  - PNG (`exportToBlob`): **62.6 ms**, `196,348 B` (`blob:` URL 미리보기·인쇄 정상)
- **5,000 요소 벤치마크** (사각형 2,500 + 한글 텍스트 2,000 + 화살표 500):
  - 렌더 시간: **124.3 ms**
  - 직렬화 JSON 크기: **2,579,353 B (2,518.9 KiB)** → **8.2절 512 KiB 상한 초과**

---

## 3. 설계 8장(DESIGN-v2)에 반영할 변경 사항

1. **CSP & CDN 차단 필수 조치 2건 명시 (8.3절)**
   - **원인 ① (Excalidraw CDN 폴백)**: `@excalidraw/excalidraw@0.18.1`은 `window.EXCALIDRAW_ASSET_PATH`가 설정돼 있어도 `new FontFace()`의 `src` 목록에 `https://esm.sh/...` 폴백을 무조건 추가한다. Chromium/WebView2는 `new FontFace()` 생성 시점에 `src` 내 모든 URL을 검사하므로 `font-src 'self'`에서 **230건의 CSP 위반**이 발생한다.
     → **대응**: `vite.config.ts`의 `excalidrawNoCdnFallback()` 플러그인처럼 로컬 자산 경로가 있으면 `ASSETS_FALLBACK_URL`을 생략해야 한다. 또한 `EXCALIDRAW_ASSET_PATH`는 ES `import` 호이스팅보다 먼저 실행되도록 별도 선행 모듈(`initExcalidrawAssets.ts`)로 분리해야 한다.
   - **원인 ② (SVG 폰트 서브세터 `eval`)**: `exportToSvg` 기본값(`skipInliningFonts: false`)은 내부 `harfbuzz` 서브세터가 Web Worker와 `new Function`을 호출해 `script-src 'self'`에서 `EvalError` CSP 위반을 일으킨다.
     → **대응**: `exportToSvg(..., { skipInliningFonts: true })`를 고정하고, 파일 저장용 독립 SVG일 때만 로컬 Pretendard woff2를 1회 인라인한다. 이 방식을 쓰면 **`worker-src`나 `unsafe-eval`, `font-src data:`를 CSP에 추가할 필요가 없다.**
2. **장면 크기(512 KiB)와 요소 수(5,000개) 상한 정합성 수정 (8.2절·12.3절)**
   - Excalidraw 요소 1개는 평균 약 **515 B**이므로 512 KiB JSON에는 최대 **약 1,000개** 요소만 들어간다(5,000 요소 = 약 2.46 MiB).
   - 8.1 수용 기준 와이어프레임(버튼 12, 이미지 3)이 33요소·20.4 KiB임을 감안해, **권장안**: 요소 상한을 `1,000개`(512 KiB 유지)로 현실화하거나, 5,000 요소를 유지하려면 서버 원문 상한을 `3 MiB`(압축 후 TOAST 약 300 KiB)로 상향한다.
3. **한글 폰트 등록 전략 (8.3절·16.1절)**
   - 기본 글꼴을 `FONT_FAMILY.Nunito`(Normal)로 두고, `Nunito`/`Excalifont`/`Comic Shanns`/`Liberation Sans`의 한글 유니코드 범위(`U+1100-11FF, U+3130-318F, U+A960-A97F, U+AC00-D7A3, U+D7B0-D7FF`)를 단일 로컬 Pretendard Variable woff2에 매핑한다.
   - 중국어 `Xiaolai`(12.37 MiB)는 번들에서 제외한다.
4. **타문서 이미지 붙여넣기 메타데이터 (8.2절)**
   - `pt_files` 외에 각 `image` 요소의 `customData`에 `{ att: "att:<uuid>", docId: number }`를 함께 기록해 두면, 다른 문서에서 복사·붙여넣기한 이미지를 클라이언트가 즉시 판별해 현재 문서 첨부로 재업로드할 수 있다.

---

## 4. 스크린샷 (`docs/screenshots/poc/`)

- `01-wireframe-light.png`: 1920×1080 프레임, 버튼 12개, 한글 라벨, 이미지 3장 (밝은 테마)
- `02-korean-ime-edit.png`: 한글 IME 조합 입력 및 줄바꿈 직후
- `03-after-roundtrip.png`: `strip` → 캔버스 초기화 → `hydrate` 복원 후 동일성 확인
- `04-export-preview.png`: 타문서 이미지 재업로드 + SVG/PNG/인쇄(`blob:`) 미리보기
- `05-wireframe-dark.png`: 어두움 테마 동기화 (첨부 이미지 미반전)
- `06-perf-5000.png`: 5,000 요소 장면 렌더 (124.3 ms)

---

## 5. 레인 B 재사용 가능 코드 위치

- `app/src/poc/canvas/initExcalidrawAssets.ts` — `EXCALIDRAW_ASSET_PATH` 선행 초기화
- `app/src/poc/canvas/types.ts` — `PtCanvasSceneV1`, 허용 요소/상태 상수, `AttachmentStore` 인터페이스
- `app/src/poc/canvas/canvasFonts.ts` — 로컬 Pretendard 등록·선로드·SVG 인라인 헬퍼
- `app/src/poc/canvas/canvasCodec.ts` (+ `canvasCodec.test.ts`) — `stripScene`, `hydrateScene`, `syncAndReuploadImages`, `extractSearchText`
- `app/src/poc/canvas/canvasExport.ts` — `exportSceneToSvg`, `exportSceneToPngBlob`, `printSceneViaBlob`
- `app/src/poc/canvas/sampleScenes.ts` — 수용 기준 와이어프레임·5,000 요소·타문서 붙여넣기 픽스처
- `app/src/poc/PocCanvasPage.tsx` — `#/poc/canvas` 독립 PoC 검증 페이지 (기존 앱 화면 무수정)
- `scripts/copy-excalidraw-assets.mjs` — `Xiaolai` 제외 로컬 Excalidraw 폰트 복사 스크립트
- `scripts/verify-poc-canvas.mjs` — 엄격 CSP + Edge CDP 자동 검증 및 스크린샷 캡처 스크립트
- `vite.config.ts` — `excalidrawNoCdnFallback()` 플러그인

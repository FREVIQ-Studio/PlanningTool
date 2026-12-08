// Excalidraw 모듈이 평가되기 전에 반드시 먼저 import되어야 하는 사이드이펙트 모듈.
// ES Module import 호이스팅 때문에 같은 파일 안의 함수 호출보다 먼저 실행되도록 별도 파일로 분리한다.
if (typeof window !== 'undefined') {
  (window as Window & { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = '/excalidraw-assets/';
}

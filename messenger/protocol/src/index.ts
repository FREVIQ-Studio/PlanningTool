// @folio/messenger-protocol — 메신저 서버·앱·pt가 함께 쓰는 계약 (설계 6.2, 7, 10.2)
// 앱과 CLI는 고치지 않고 가져다 쓴다(설계 9.3). 바꿀 때는 test/snapshot.test.ts 스냅샷이 함께 바뀐다.
// 이 파일은 브라우저에서도 돈다(node: 모듈 없음). Node 전용 도우미는 './node'.
export * from './version';
export * from './ids';
export * from './errors';
export * from './models';
export * from './auth';
export * from './endpoint';
export * from './http';
export * from './ws';
export * from './canonical';

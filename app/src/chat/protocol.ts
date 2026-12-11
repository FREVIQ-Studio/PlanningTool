// 메신저 계약(messenger/protocol)을 앱에서 가져다 쓰는 한 곳. 계약은 고치지 않고 가져온다(설계 9.3).
// 앱 vite·tsconfig 설정을 건드리지 않도록 상대 경로로 가져온다.
export * from '../../../messenger/protocol/src/index';

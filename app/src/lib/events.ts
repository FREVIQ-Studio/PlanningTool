export type AppEvent =
  | { type: 'doc:saved'; docId: number; revNo: number }
  | { type: 'doc:published'; docId: number; version: number }
  | { type: 'issue:changed'; issueId: number }
  | { type: 'sync:changed'; types: string[] | 'all' };

const events = new EventTarget();
export function emitAppEvent(event: AppEvent) {
  events.dispatchEvent(new CustomEvent(event.type, { detail: event }));
}
export function onAppEvent<T extends AppEvent['type']>(type: T, listener: (event: Extract<AppEvent, { type: T }>) => void) {
  const callback = (event: Event) => listener((event as CustomEvent<Extract<AppEvent, { type: T }>>).detail);
  events.addEventListener(type, callback);
  return () => events.removeEventListener(type, callback);
}

// 레인 A

// 레인 B

// v0.3

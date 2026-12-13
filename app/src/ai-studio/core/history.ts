import type { Thread } from './chat';
import { projectUrl } from '../../lib/project';

type Entry = Pick<Thread, 'uid' | 'key' | 'model' | 'provider' | 'messages' | 'readOnly'> & {
  owner: string;
  updated: number;
};
const owner = (uid: string) => JSON.stringify([projectUrl, uid]);
let database: Promise<IDBDatabase> | undefined;
function open() {
  return (database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('folio-conversations', 1);
    request.onupgradeneeded = () =>
      request.result
        .createObjectStore('threads', { keyPath: ['owner', 'key'] })
        .createIndex('owner', 'owner');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  }));
}
export async function history(uid: string): Promise<Thread[]> {
  if (typeof indexedDB === 'undefined') return [];
  const db = await open();
  return new Promise((resolve, reject) => {
    const request = db.transaction('threads').objectStore('threads').index('owner').getAll(owner(uid));
    request.onerror = () => reject(request.error);
    request.onsuccess = () =>
      resolve(
        (request.result as Entry[])
          .filter((x) => x.uid === uid)
          .sort((a, b) => b.updated - a.updated)
          .map((x) => ({ ...x, grants: new Set<number>(), draft: '' })),
      );
  });
}
export async function persist(t: Thread, remove = false) {
  if (typeof indexedDB === 'undefined') return;
  const { key, uid, provider, model, messages, readOnly } = t;
  // Reload immutable team revisions on undo instead of caching entire documents.
  const row: Entry = {
    key,
    uid,
    provider,
    model,
    messages: messages.map((m) =>
      m.change
        ? {
            ...m,
            change: { ...m.change, saved: undefined, prior: m.change.localBase ? m.change.prior : undefined },
          }
        : m,
    ),
    readOnly,
    owner: owner(uid),
    updated: Date.now(),
  };
  const db = await open();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('threads', 'readwrite');
    const store = tx.objectStore('threads');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    if (remove) store.delete([row.owner, key]);
    else store.put(row);
  });
}

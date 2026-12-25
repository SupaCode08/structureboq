/**
 * Tiny zero-dependency helpers shared between UI components and litePipeline,
 * kept separate so Vite can cleanly code-split the PDF/OCR/sheetReader chunk.
 */

/** Map sheet_type -> concise Thai label for Page Selector & Review Workspace. */
export const SHEET_TYPE_LABEL_TH: Record<string, string> = {
  footing_plan: 'แปลนฐานราก',
  framing_plan: 'แปลนคาน/พื้น',
  slab_plan: 'แปลนพื้น',
  section_detail: 'แบบขยาย',
  building_section: 'รูปตัดอาคาร',
  general_notes: 'รายการประกอบแบบ',
  drawing_index: 'สารบัญแบบ',
};

export const isPlanSheetType = (t?: string) => t === 'footing_plan' || t === 'framing_plan' || t === 'slab_plan';

/** Minimal IndexedDB key-value store for autosave backups & OCR cache (returns null when unavailable). */
export interface KeyValueStore<T> {
  get: (key: string) => Promise<T | undefined>;
  put: (key: string, value: T) => Promise<void>;
  delete: (key: string) => Promise<void>;
  keys: () => Promise<string[]>;
}

export function indexedDbStore<T>(dbName: string, storeName: string): KeyValueStore<T> | null {
  if (typeof indexedDB === 'undefined') return null;
  let dbp: Promise<IDBDatabase> | null = null;
  const open = () => {
    if (!dbp) {
      dbp = new Promise((res, rej) => {
        const req = indexedDB.open(dbName, 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains(storeName)) req.result.createObjectStore(storeName);
        };
        req.onsuccess = () => res(req.result);
        req.onerror = () => rej(req.error);
      });
    }
    return dbp;
  };
  const run = <R>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<R>) =>
    open().then(
      db =>
        new Promise<R>((res, rej) => {
          const tx = db.transaction(storeName, mode);
          const req = fn(tx.objectStore(storeName));
          req.onsuccess = () => res(req.result);
          req.onerror = () => rej(req.error);
        }),
    );
  return {
    get: k => run<T | undefined>('readonly', s => s.get(k)),
    put: (k, v) => run('readwrite', s => s.put(v, k)).then(() => undefined),
    delete: k => run('readwrite', s => s.delete(k)).then(() => undefined),
    keys: () => run<IDBValidKey[]>('readonly', s => s.getAllKeys()).then(ks => ks.map(String)),
  };
}

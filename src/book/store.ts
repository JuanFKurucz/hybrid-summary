import type { Book } from "./book";

/** A saved result keeps the source it was made with, so its badge never changes. */
export interface SavedResult {
  readonly text: string;
  readonly source: "on-device" | "cloud";
}

export interface SavedAnswer extends SavedResult {
  readonly question: string;
}

export interface Position {
  readonly chapter: number;
  readonly section: number;
}

/** Everything remembered about one book, keyed by the hash of its text. */
export interface BookState {
  readonly position: Position;
  readonly summaries: Record<string, SavedResult>;
  readonly chapterSummaries: Record<string, SavedResult>;
  readonly answers: Record<string, SavedAnswer>;
}

export interface LastBook {
  readonly hash: string;
  readonly book: Book;
}

export const EMPTY_STATE: BookState = {
  position: { chapter: 0, section: 0 },
  summaries: {},
  chapterSummaries: {},
  answers: {},
};

/** Storage lives in the browser only. Every method may reject when it is blocked or full. */
export interface BookStore {
  loadLast(): Promise<LastBook | null>;
  loadState(hash: string): Promise<BookState | null>;
  saveBook(last: LastBook): Promise<void>;
  saveState(hash: string, state: BookState): Promise<void>;
  /** Removes the last book, and the position and results saved for `hash`. */
  forget(hash: string): Promise<void>;
}

/** Synchronous 53-bit hash (cyrb53) of the title and every section's text. */
export function hashBook(book: Book): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  const feed = (text: string) => {
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ code, 2654435761);
      h2 = Math.imul(h2 ^ code, 1597334677);
    }
  };
  feed(book.title);
  for (const chapter of book.chapters) {
    feed(`\u0001${chapter.title}`);
    for (const section of chapter.sections) feed(`\u0002${section.text}`);
  }
  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** In-memory store, for tests and for browsers without IndexedDB. */
export function createMemoryStore(): BookStore {
  let last: LastBook | null = null;
  const states = new Map<string, BookState>();
  return {
    async loadLast() {
      return last;
    },
    async loadState(hash) {
      return states.get(hash) ?? null;
    },
    async saveBook(next) {
      last = next;
    },
    async saveState(hash, state) {
      states.set(hash, state);
    },
    async forget(hash) {
      if (last?.hash === hash) last = null;
      states.delete(hash);
    },
  };
}

const DB_NAME = "hybrid-summary";
const STORE = "reader";
const LAST_KEY = "last-book";
const stateKey = (hash: string) => `state:${hash}`;

function wait<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("Storage was aborted"));
  });
}

/** IndexedDB store: one object store, a record for the last book and one per book hash. */
export function createIdbStore(
  factory: IDBFactory | undefined = typeof indexedDB === "undefined"
    ? undefined
    : indexedDB,
): BookStore {
  let opened: Promise<IDBDatabase> | null = null;
  function open(): Promise<IDBDatabase> {
    if (!factory) return Promise.reject(new Error("IndexedDB is unavailable"));
    if (!opened) {
      const request = factory.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      opened = wait(request);
      // A failed open is retried on the next call instead of cached.
      opened.catch(() => {
        opened = null;
      });
    }
    return opened;
  }
  async function get<T>(key: string): Promise<T | null> {
    const db = await open();
    const value = await wait(
      db.transaction(STORE, "readonly").objectStore(STORE).get(key),
    );
    return (value as T | undefined) ?? null;
  }
  async function put(key: string, value: unknown): Promise<void> {
    const db = await open();
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(value, key);
    await finished(tx);
  }
  return {
    loadLast: () => get<LastBook>(LAST_KEY),
    loadState: (hash) => get<BookState>(stateKey(hash)),
    saveBook: (last) => put(LAST_KEY, last),
    saveState: (hash, state) => put(stateKey(hash), state),
    async forget(hash) {
      const db = await open();
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete(LAST_KEY);
      tx.objectStore(STORE).delete(stateKey(hash));
      await finished(tx);
    },
  };
}

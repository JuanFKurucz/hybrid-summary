import { expect, it } from "vitest";
import type { Book } from "./book";
import {
  EMPTY_STATE,
  createIdbStore,
  createMemoryStore,
  hashBook,
} from "./store";

const book = (text: string, title = "T"): Book => ({
  title,
  chapters: [{ title: "C", sections: [{ id: "s1", text }] }],
});

it("hashes the same text the same way and different text differently", () => {
  expect(hashBook(book("abc"))).toBe(hashBook(book("abc")));
  expect(hashBook(book("abc"))).not.toBe(hashBook(book("abd")));
  expect(hashBook(book("abc"))).not.toBe(hashBook(book("abc", "Other")));
});

it("keeps state per book hash and forget removes the book and its state", async () => {
  const store = createMemoryStore();
  const a = { hash: hashBook(book("a")), book: book("a") };
  const b = { hash: hashBook(book("b")), book: book("b") };
  const state = {
    ...EMPTY_STATE,
    summaries: { s1: { text: "x", source: "cloud" as const } },
  };
  await store.saveBook(a);
  await store.saveState(a.hash, state);
  await store.saveState(b.hash, EMPTY_STATE);
  expect(await store.loadLast()).toEqual(a);
  expect((await store.loadState(a.hash))?.summaries.s1.source).toBe("cloud");

  await store.forget(a.hash);
  expect(await store.loadLast()).toBeNull();
  expect(await store.loadState(a.hash)).toBeNull();
  expect(await store.loadState(b.hash)).toEqual(EMPTY_STATE);
});

it("rejects instead of throwing when IndexedDB is unavailable", async () => {
  const store = createIdbStore(undefined);
  await expect(store.loadLast()).rejects.toThrow(/unavailable/);
  await expect(store.saveBook({ hash: "h", book: book("a") })).rejects.toThrow(
    /unavailable/,
  );
});

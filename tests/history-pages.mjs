import test from "node:test";
import assert from "node:assert/strict";
import { loadPages, mergeNewest, withDeadline, MAX_RECORDS, PAGE_SIZE } from "../web/src/historyPages.ts";
const key = record => record.at;
/** Behaves like the server: newest first, strictly before the cursor. */
const server = (times, size = PAGE_SIZE) => async before => {
  const rows = times.filter(at => before === null || at < before).sort((a, b) => b - a);
  const records = rows.slice(0, size).map(at => ({ at }));
  return { records, next_before: rows.length > size ? records.at(-1).at : null };
};
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

test("a lookup reads every page of its range, once and in order", async () => {
  const result = await loadPages(server(range(1, 2500)));
  assert.equal(result.next_before, null);
  assert.deepEqual(result.records.map(key), range(1, 2500).reverse());
});
test("a load stops at its bound, reports that more remains and continues from there", async () => {
  const fetchPage = server(range(1, MAX_RECORDS + 50));
  const first = await loadPages(fetchPage);
  assert.equal(first.records.length, MAX_RECORDS);
  assert.equal(first.next_before, 51);
  const rest = await loadPages(fetchPage, first.next_before);
  assert.deepEqual(rest.records.map(key), range(1, 50).reverse());
  assert.equal(rest.next_before, null);
});
test("a failed later page keeps what was read and never reports a complete range", async () => {
  const fetchPage = server(range(1, 2500));
  let calls = 0;
  const result = await loadPages(before => ++calls > 1 ? Promise.reject(Error("Busy")) : fetchPage(before));
  assert.equal(result.records.length, PAGE_SIZE);
  assert.equal(result.next_before, 1501);
  assert.equal(result.failed.message, "Busy");
  await assert.rejects(loadPages(() => Promise.reject(Error("Busy"))), /Busy/);
});
test("a refresh keeps the older rows and never leaves a hidden gap", async () => {
  const loaded = await loadPages(server(range(1, 25), 10));
  const merged = mergeNewest(loaded, await server(range(1, 28), 10)(null), key);
  assert.deepEqual(merged.records.map(key), range(1, 28).reverse());
  assert.equal(merged.next_before, null);
  assert.equal(mergeNewest(loaded, await server(range(1, 60), 10)(null), key), null);
  const erased = mergeNewest(loaded, { records: [], next_before: null }, key);
  assert.deepEqual(erased.records, []);
});
test("progress counts up as pages arrive", async () => {
  const seen = [];
  await loadPages(server(range(1, 2500)), null, count => seen.push(count));
  assert.deepEqual(seen, [1000, 2000, 2500]);
});
test("a request that never answers fails with an explanation; leaving the page stays silent", async () => {
  const stalled = signal => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))));
  await assert.rejects(withDeadline(new AbortController().signal, stalled, 20), /did not answer/);
  const left = new AbortController();
  const pending = withDeadline(left.signal, stalled, 5000);
  left.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(await withDeadline(new AbortController().signal, async () => 7, 20), 7);
});

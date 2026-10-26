import test from "node:test";
import assert from "node:assert/strict";
import { BarStore } from "../../src/data/index.js";
import { MINUTE, T0, bars, times } from "./fixtures.js";

const at = (i) => T0 + i * MINUTE;

function store10() {
  const store = new BarStore();
  store.merge(bars([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]));
  return store;
}

test("slice: no options returns all bars", () => {
  assert.deepEqual(times(store10().slice()), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test("slice: from and to are inclusive", () => {
  assert.deepEqual(times(store10().slice({ from: at(2), to: at(5) })), [2, 3, 4, 5]);
  assert.deepEqual(times(store10().slice({ from: at(2) + 1, to: at(5) - 1 })), [3, 4]);
});

test("slice: asOf is inclusive and never exposes later bars", () => {
  const store = store10();
  assert.deepEqual(times(store.slice({ asOf: at(4) })), [0, 1, 2, 3, 4]);
  assert.deepEqual(times(store.slice({ asOf: at(4) + MINUTE - 1 })), [0, 1, 2, 3, 4]);
  assert.deepEqual(times(store.slice({ asOf: at(0) - 1 })), []);
});

test("slice: asOf overrides a later `to`", () => {
  assert.deepEqual(times(store10().slice({ from: at(1), to: at(9), asOf: at(3) })), [1, 2, 3]);
  assert.deepEqual(times(store10().slice({ to: at(2), asOf: at(8) })), [0, 1, 2]);
});

test("slice: asOf holds after newer bars are merged", () => {
  const store = store10();
  store.merge(bars([10, 11, 12]));
  assert.ok(store.slice({ asOf: at(5) }).every((b) => b.time <= at(5)));
  assert.equal(store.slice({ asOf: at(5) }).length, 6);
});

test("slice: asOf before `from` or inverted range is empty", () => {
  assert.deepEqual(store10().slice({ from: at(5), asOf: at(3) }), []);
  assert.deepEqual(store10().slice({ from: at(6), to: at(2) }), []);
});

test("slice: null and undefined bounds mean unbounded", () => {
  assert.equal(store10().slice({ from: null, to: undefined, asOf: null }).length, 10);
});

test("slice: invalid bounds throw INVALID_RANGE", () => {
  const store = store10();
  for (const options of [{ asOf: NaN }, { asOf: "1" }, { from: Infinity }, { to: {} }]) {
    assert.throws(() => store.slice(options), (e) => e.code === "INVALID_RANGE");
  }
  assert.throws(() => store.slice(null), (e) => e.code === "INVALID_OPTION");
});

test("slice: empty store returns an empty array", () => {
  assert.deepEqual(new BarStore().slice({ asOf: at(1) }), []);
});

test("slice: each call returns a new array", () => {
  const store = store10();
  assert.notEqual(store.slice(), store.slice());
});

import assert from "node:assert/strict";
import test from "node:test";

import { RefreshScheduler } from "../../src/data/refresh-scheduler.js";

function fakeTimers() {
  let nextId = 1;
  const timers = new Map();
  return {
    setTimer(callback, delay) {
      const id = nextId++;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimer(id) { timers.delete(id); },
    take() {
      assert.equal(timers.size, 1);
      const [id, timer] = timers.entries().next().value;
      timers.delete(id);
      return timer;
    },
    get size() { return timers.size; },
  };
}

test("schedules the next refresh only after a successful task settles", async () => {
  const timers = fakeTimers();
  let calls = 0;
  const scheduler = new RefreshScheduler({
    task: async () => { calls += 1; },
    intervalMs: 12000,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: () => 1234,
  });

  scheduler.start();
  const first = timers.take();
  assert.equal(first.delay, 12000);
  first.callback();
  await scheduler.currentRun;
  assert.equal(calls, 1);
  assert.equal(scheduler.snapshot().lastSuccessAt, 1234);
  assert.equal(timers.take().delay, 12000);
});

test("backs off after failures and resets after recovery", async () => {
  const timers = fakeTimers();
  const outcomes = [new Error("offline"), new Error("still offline"), null];
  const scheduler = new RefreshScheduler({
    task: async () => { const outcome = outcomes.shift(); if (outcome) throw outcome; },
    intervalMs: 12000,
    maxIntervalMs: 60000,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });

  scheduler.start({ immediate: true });
  let timer = timers.take();
  assert.equal(timer.delay, 0);
  timer.callback();
  await scheduler.currentRun;
  timer = timers.take();
  assert.equal(timer.delay, 24000);
  timer.callback();
  await scheduler.currentRun;
  timer = timers.take();
  assert.equal(timer.delay, 48000);
  timer.callback();
  await scheduler.currentRun;
  assert.equal(scheduler.snapshot().failures, 0);
  assert.equal(timers.take().delay, 12000);
});

test("coalesces wake calls while a refresh is running", async () => {
  const timers = fakeTimers();
  let release;
  let calls = 0;
  const scheduler = new RefreshScheduler({
    task: () => { calls += 1; return new Promise((resolve) => { release = resolve; }); },
    intervalMs: 12000,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });

  scheduler.start({ immediate: true });
  timers.take().callback();
  await Promise.resolve();
  scheduler.wake();
  scheduler.wake();
  release();
  await scheduler.currentRun;
  const queued = timers.take();
  assert.equal(queued.delay, 0);
  queued.callback();
  await Promise.resolve();
  assert.equal(calls, 2);
  release();
  await scheduler.currentRun;
});

test("does not run the task while paused", async () => {
  const timers = fakeTimers();
  let calls = 0;
  let paused = true;
  const scheduler = new RefreshScheduler({
    task: async () => { calls += 1; },
    intervalMs: 12000,
    isPaused: () => paused,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });

  scheduler.start({ immediate: true });
  timers.take().callback();
  await Promise.resolve();
  assert.equal(calls, 0);
  assert.equal(timers.take().delay, 12000);
  paused = false;
  scheduler.wake();
  timers.take().callback();
  await scheduler.currentRun;
  assert.equal(calls, 1);
});

test("caps repeated failure backoff at the configured maximum", async () => {
  const timers = fakeTimers();
  const scheduler = new RefreshScheduler({
    task: async () => { throw new Error("offline"); },
    intervalMs: 12000,
    maxIntervalMs: 60000,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });

  scheduler.start({ immediate: true });
  const expected = [24000, 48000, 60000, 60000];
  timers.take().callback();
  for (const delay of expected) {
    await scheduler.currentRun;
    const timer = timers.take();
    assert.equal(timer.delay, delay);
    timer.callback();
  }
  await scheduler.currentRun;
});

test("stopping during a task prevents any later reschedule", async () => {
  const timers = fakeTimers();
  let release;
  const scheduler = new RefreshScheduler({
    task: () => new Promise((resolve) => { release = resolve; }),
    intervalMs: 12000,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });

  scheduler.start({ immediate: true });
  timers.take().callback();
  await Promise.resolve();
  scheduler.stop();
  release();
  await scheduler.currentRun;
  assert.equal(timers.size, 0);
  assert.equal(scheduler.snapshot().started, false);
  assert.equal(scheduler.snapshot().nextDelayMs, null);
});

function positiveNumber(value, fallback) {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Schedules one refresh at a time. The next timer starts only after the
 * current task settles, so slow data providers cannot create request piles.
 */
export class RefreshScheduler {
  constructor({
    task,
    intervalMs,
    maxIntervalMs = intervalMs,
    backoffFactor = 2,
    isPaused = () => false,
    onState = () => {},
    // Wrap browser timer globals instead of storing their unbound methods.
    // Chromium's Window timers can throw "Illegal invocation" when called
    // later as `this.setTimer(...)` with the scheduler as their receiver.
    setTimer = (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimer = (timer) => clearTimeout(timer),
    now = Date.now,
  } = {}) {
    if (typeof task !== "function") throw new TypeError("RefreshScheduler task must be a function");
    this.task = task;
    this.intervalMs = positiveNumber(intervalMs, 12000);
    this.maxIntervalMs = Math.max(this.intervalMs, positiveNumber(maxIntervalMs, this.intervalMs));
    this.backoffFactor = Math.max(1, positiveNumber(backoffFactor, 2));
    this.isPaused = isPaused;
    this.onState = onState;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.now = now;
    this.timer = null;
    this.running = false;
    this.started = false;
    this.pending = false;
    this.failures = 0;
    this.lastSuccessAt = 0;
    this.lastError = null;
    this.nextDelayMs = null;
    this.currentRun = null;
  }

  snapshot() {
    return Object.freeze({
      started: this.started,
      running: this.running,
      failures: this.failures,
      lastSuccessAt: this.lastSuccessAt,
      lastError: this.lastError,
      nextDelayMs: this.nextDelayMs,
    });
  }

  emit() {
    this.onState(this.snapshot());
  }

  delayAfterFailure() {
    return Math.min(this.maxIntervalMs, this.intervalMs * this.backoffFactor ** this.failures);
  }

  schedule(delayMs) {
    if (!this.started) return;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.nextDelayMs = Math.max(0, delayMs);
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.trigger();
    }, this.nextDelayMs);
    this.emit();
  }

  start({ immediate = false } = {}) {
    if (this.started) return;
    this.started = true;
    this.schedule(immediate ? 0 : this.intervalMs);
  }

  stop() {
    this.started = false;
    this.pending = false;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    this.nextDelayMs = null;
    this.emit();
  }

  wake() {
    if (!this.started) return;
    if (this.running) {
      this.pending = true;
      return;
    }
    this.schedule(0);
  }

  trigger() {
    if (!this.started) return Promise.resolve({ status: "stopped" });
    if (this.running) {
      this.pending = true;
      return this.currentRun;
    }
    if (this.isPaused()) {
      this.schedule(this.intervalMs);
      return Promise.resolve({ status: "paused" });
    }

    this.running = true;
    this.nextDelayMs = null;
    this.emit();
    this.currentRun = Promise.resolve()
      .then(() => this.task())
      .then(() => {
        this.failures = 0;
        this.lastError = null;
        this.lastSuccessAt = this.now();
        return { status: "success" };
      })
      .catch((error) => {
        this.failures += 1;
        this.lastError = error instanceof Error ? error.message : String(error);
        return { status: "error", error };
      })
      .finally(() => {
        this.running = false;
        this.currentRun = null;
        if (!this.started) {
          this.emit();
          return;
        }
        if (this.pending) {
          this.pending = false;
          this.schedule(0);
          return;
        }
        this.schedule(this.failures ? this.delayAfterFailure() : this.intervalMs);
      });
    return this.currentRun;
  }
}

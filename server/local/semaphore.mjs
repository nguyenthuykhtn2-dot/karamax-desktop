var AsyncSemaphore = class {
  maxConcurrency;
  activeCount = 0;
  queue = [];
  reservedSlots = /* @__PURE__ */ new Map();
  constructor(maxConcurrency = 1) {
    this.maxConcurrency = Math.max(1, Math.floor(maxConcurrency));
  }
  get max() {
    return this.maxConcurrency;
  }
  get active() {
    return this.activeCount;
  }
  get pending() {
    return this.queue.length;
  }
  get reservedCount() {
    return this.reservedSlots.size;
  }
  setMaxConcurrency(n) {
    this.maxConcurrency = Math.max(1, Math.floor(n));
    this.drain();
  }
  acquire(jobId = null, priority = 0) {
    if (jobId && this.reservedSlots.has(jobId)) {
      const timer = this.reservedSlots.get(jobId);
      clearTimeout(timer);
      this.reservedSlots.delete(jobId);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.queue.push({ resolve, jobId, priority: Number(priority) || 0 });
      if (this.queue.length > 1) {
        this.queue.sort((a, b) => b.priority - a.priority);
      }
      this.drain();
    });
  }
  releaseWithHandoff(jobId, ttlMs = 5e3) {
    if (!jobId) {
      this.release();
      return;
    }
    const existingIdx = this.queue.findIndex((item) => item.jobId === jobId);
    if (existingIdx !== -1) {
      const [nextItem] = this.queue.splice(existingIdx, 1);
      nextItem.resolve();
      return;
    }
    const prevTimer = this.reservedSlots.get(jobId);
    if (prevTimer) {
      clearTimeout(prevTimer);
    }
    const timer = setTimeout(() => {
      if (this.reservedSlots.has(jobId)) {
        this.reservedSlots.delete(jobId);
        this.activeCount = Math.max(0, this.activeCount - 1);
        this.drain();
      }
    }, Math.max(50, ttlMs));
    if (typeof timer.unref === "function") {
      timer.unref();
    }
    this.reservedSlots.set(jobId, timer);
  }
  release() {
    this.activeCount = Math.max(0, this.activeCount - 1);
    this.drain();
  }
  clearReservations() {
    for (const timer of this.reservedSlots.values()) {
      clearTimeout(timer);
    }
    const released = this.reservedSlots.size;
    this.reservedSlots.clear();
    this.activeCount = Math.max(0, this.activeCount - released);
    this.drain();
  }
  drain() {
    while (this.activeCount < this.maxConcurrency && this.queue.length > 0) {
      this.activeCount++;
      const next = this.queue.shift();
      next.resolve();
    }
  }
};

export {
  AsyncSemaphore
};

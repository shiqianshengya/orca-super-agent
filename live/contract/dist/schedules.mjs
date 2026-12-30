export class FastSlow {
    #run = null;
    #closed = false;
    #decisions = 0;
    #ticks = 0;
    #port;
    #target;
    constructor(p, target) { this.#port = p; this.#target = Object.freeze({ ...target }); }
    offer(tick, scene) {
        if (this.#closed)
            return;
        this.#ticks++;
        this.#port.observe(tick, scene);
        this.pump();
    }
    pump() {
        if (this.#closed || this.#run || this.#port.loop.view()?.stage !== "idle")
            return;
        const t = this.#port.propose(this.#target);
        if (!t)
            return;
        this.#decisions++;
        this.#run = Promise.resolve().then(() => { if (this.#closed || !this.#port.loop.strong(t))
            return 'stale'; return this.#port.decide(t); })
            .catch(() => { this.#port.stop(); }).then(() => { this.#run = null; });
    }
    async flush() { if (this.#run)
        await this.#run; }
    interrupt() { if (!this.#closed)
        this.#port.stop(); }
    async close() { this.#closed = true; this.#port.stop(); await this.flush(); }
    get stats() { return { ticks: this.#ticks, decisions: this.#decisions, slowOutstanding: this.#run ? 1 : 0, frameOutstanding: this.#port.loop.frames.queued, closed: this.#closed }; }
}

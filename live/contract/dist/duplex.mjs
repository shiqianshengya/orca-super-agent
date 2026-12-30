var _a;
export const protocol = "orca-live.duplex/1";
export const screens = {
    left: { left: -1600, top: 200, width: 1600, height: 900, dpi: 120 },
    right: { left: 0, top: 0, width: 1920, height: 1080, dpi: 144 }
};
const scenes = new Set(["form", "ready", "complete"]);
const integer = (v) => Number.isSafeInteger(v);
function yes(ok, why) { if (!ok)
    throw Error(why); }
export function validTarget(t) { const m = screens[t.screen]; return !!m && integer(t.x) && integer(t.y) && t.x >= m.left && t.x < m.left + m.width && t.y >= m.top && t.y < m.top + m.height; }
export function localDip(t) { yes(validTarget(t), "off monitor"); const m = screens[t.screen]; return { x: (t.x - m.left) * 96 / m.dpi, y: (t.y - m.top) * 96 / m.dpi }; }
export class Inbox {
    #slot = null;
    #last = -1;
    #scene = null;
    replaced = 0;
    unchanged = 0;
    stale = 0;
    sampled = 0;
    push(tick, scene) {
        yes(integer(tick) && tick >= 0 && scenes.has(scene), "invalid fixture");
        if (tick <= this.#last) {
            this.stale++;
            return;
        }
        this.#last = tick;
        if ((this.#slot?.scene ?? this.#scene) === scene) {
            this.unchanged++;
            return;
        }
        if (this.#slot)
            this.replaced++;
        this.#slot = { tick, scene };
    }
    drain() {
        let f = this.#slot;
        this.#slot = null;
        if (!f)
            return null;
        if (f.scene === this.#scene) {
            this.unchanged++;
            return null;
        }
        this.#scene = f.scene;
        this.sampled++;
        return f;
    }
    clear() { this.#slot = null; this.#scene = null; }
    get queued() { return this.#slot ? 1 : 0; }
}
const none = { screen: "right", x: 752, y: 488 };
export class Duplex {
    frames = new Inbox();
    goal = "audit-fixture";
    #seq = 0;
    #epoch = 0;
    #stage = "idle";
    #op = 0;
    #now = 0;
    #deadline = -1;
    #grant = false;
    #sent = false;
    #bound = 0;
    #ticket = null;
    #target = none;
    #memo = [];
    #journal = [];
    static CAP = 32;
    #fits(t) { return t.epoch === this.#epoch && t.op === this.#op && this.#ticket?.epoch === t.epoch; }
    #paint(s) {
        this.#stage = s;
        const event = Object.freeze({ protocol, seq: ++this.#seq, epoch: this.#epoch, goal: this.goal, stage: s, op: this.#op, ...this.#target, receipt: s === "observed" });
        this.#journal.push(event);
        if (this.#journal.length > _a.CAP)
            this.#journal.shift();
        this.#memo.push({ tick: this.#now, epoch: this.#epoch, state: s });
        if (this.#memo.length > _a.CAP)
            this.#memo.shift();
        return event;
    }
    view() { return this.#journal.at(-1) ?? null; }
    get events() { return this.#journal.slice(); }
    recall(from, to) { yes(integer(from) && integer(to) && from <= to, "bad interval"); return this.#memo.filter(m => m.tick >= from && m.tick <= to).map(m => ({ ...m })); }
    tick(t) {
        yes(integer(t) && t >= this.#now, "clock regression");
        this.#now = t;
        if (this.#grant && t >= this.#deadline)
            this.stop();
    }
    // One fixture session may have only one operation outstanding. Once sent, stop never authorizes replay.
    authorize(until) { yes(!this.#sent && !this.#grant && integer(until) && until > this.#now, "unavailable"); this.frames.clear(); this.#epoch++; this.#grant = true; this.#deadline = until; return this.#paint("idle"); }
    fast(target) {
        yes(this.#grant && !this.#sent && !this.#ticket && validTarget(target), "no live permit");
        this.#op++;
        this.#target = Object.freeze({ ...target });
        this.#ticket = Object.freeze({ epoch: this.#epoch, op: this.#op });
        this.#paint("planned");
        return this.#ticket;
    }
    strong(t) { return this.#grant && this.#fits(t) && this.#stage === "planned"; }
    // Adapter must call synchronously before handing this one ticket across the receiver boundary.
    commit(t) { yes(this.strong(t) && !this.#sent, "stale/duplicate commit"); this.#sent = true; this.#bound = t.epoch; return this.#paint("submitted"); }
    missing() { yes(this.#sent, "nothing submitted"); this.#grant = false; return this.#paint("unknown"); }
    stop() { this.frames.clear(); if (!this.#grant && !this.#ticket && !this.#sent)
        return this.view(); this.#grant = false; this.#epoch++; this.#ticket = null; return this.#paint(this.#sent ? "unknown" : "canceled"); }
    // Called ONLY by trusted fixture adapter after provider's receipt verification; never takes HUD messages as input.
    settle(t, kind) {
        yes(this.#sent && t.op === this.#op && t.epoch === this.#bound, "wrong operation");
        if (kind === "uncertain")
            return this.missing();
        this.#sent = false;
        this.#ticket = null;
        this.#grant = false;
        return this.#paint(kind === "verified" ? "observed" : "blocked");
    }
}
_a = Duplex;

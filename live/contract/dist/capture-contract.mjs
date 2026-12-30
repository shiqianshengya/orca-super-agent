const need = (b) => { if (!b)
    throw Error("capture protocol"); };
const int = (s) => { if (s === undefined || !/^\d{1,7}$/.test(s))
    throw Error("counter"); const v = Number(s); need(v <= 5000000); return v; };
export class CaptureContract {
    #id = null;
    #seq = 0;
    #state = "off";
    #stats = null;
    #deadline = 0;
    #pulse = 0;
    #clock = 0;
    get view() { return { state: this.#state, stats: this.#stats, modelCalls: 0, actionWrites: 0, actionAuthorized: false }; }
    grant(session, now, explicit, leaseMs = 60000) {
        if (!explicit || this.#id !== null || !/^([0-9a-f]{32})$/.test(session) || !Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(leaseMs) || leaseMs <= 0 || leaseMs > 60000 || !Number.isSafeInteger(now + leaseMs))
            return false;
        this.#id = session;
        this.#state = "picking";
        this.#seq = 0;
        this.#stats = null;
        this.#deadline = now + leaseMs;
        this.#pulse = now;
        this.#clock = now;
        return true;
    }
    stop(state = "stopped") { this.#id = null; this.#state = state; this.#stats = null; }
    clock(now) {
        if (this.#id === null)
            return;
        if (!Number.isSafeInteger(now) || now < this.#clock) {
            this.stop("faulted");
            return;
        }
        this.#clock = now;
        if (now >= this.#deadline || (this.#state === "active" || this.#state === "selected") && now - this.#pulse > 1500)
            this.stop(now >= this.#deadline ? "expired" : "faulted");
    }
    ingress(owner, line, now) {
        if (this.#id !== owner)
            return false;
        // Expiry or an elapsed heartbeat wins before a late observation can refresh it.
        this.clock(now);
        if (this.#id !== owner)
            return false;
        try {
            need(line.length <= 196);
            const a = line.split("\t");
            need(a.length === 9 && a[0] === "orca.capture/1" && a[1] === this.#id && int(a[2]) === this.#seq + 1);
            const [w, h, f, c, d] = [int(a[4]), int(a[5]), int(a[6]), int(a[7]), int(a[8])];
            need(c <= f);
            this.#seq++;
            switch (a[3]) {
                case "picking":
                    need(this.#state === "picking" && this.#seq === 1 && w === 0 && h === 0 && f === 0 && c === 0 && d === 0);
                    break;
                case "selected":
                    need(this.#state === "picking" && this.#seq === 2 && w >= 64 && w <= 4096 && h >= 64 && h <= 2160 && f === 0 && c === 0 && d === 0 && now < this.#deadline);
                    this.#stats = Object.freeze({ width: w, height: h, frames: 0, changes: 0, dropped: 0 });
                    this.#state = "selected";
                    this.#pulse = now;
                    break;
                case "active":
                case "sample":
                    if (now >= this.#deadline) {
                        this.stop("expired");
                        return false;
                    }
                    need(a[3] === "active" ? this.#state === "selected" && this.#seq === 3 : this.#state === "active");
                    need(w >= 64 && w <= 4096 && h >= 64 && h <= 2160);
                    const s = this.#stats;
                    need(!s || (s.width === w && s.height === h && s.frames <= f && s.changes <= c && s.dropped <= d));
                    this.#stats = Object.freeze({ width: w, height: h, frames: f, changes: c, dropped: d });
                    this.#pulse = now;
                    this.#state = "active";
                    break;
                case "stopped":
                    this.stop("stopped");
                    break;
                case "failed":
                    this.stop("faulted");
                    break;
                case "expired":
                    this.stop("expired");
                    break;
                default: throw Error("unknown");
            }
            return true;
        }
        catch {
            this.stop("faulted");
            return false;
        }
    }
    // No receiver configured: observation records, even authentic ones, NEVER admit a model or desktop action.
    proposeAction(_value) { throw Error("no authorized action receiver"); }
    submitModel(_value) { throw Error("no authorized production model provider"); }
}

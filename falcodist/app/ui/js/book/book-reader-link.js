// Reader connection liveness and page-retry policy, independent of polling.

// Keeps the six-second sync lease alive while a poll waits on slow content or a
// retry delay. A heartbeat probe runs only when nothing renewed recently; its
// replies are fenced to the identity that started it.
export function createLeaseKeeper({ probe, onLost, leaseMs = 6000, heartbeatMs = 1000, idleMs = 1500,
    now = () => performance.now(), timers = globalThis }) {
    let owner = null, renewed = 0, leaseTimer = null, beatTimer = null, probing = null;
    const stop = () => {
        owner = null;
        probing = null;
        timers.clearTimeout(leaseTimer);
        timers.clearInterval(beatTimer);
        leaseTimer = beatTimer = null;
    };
    const lose = (identity, reason) => {
        if (owner !== identity) return;
        stop();
        onLost(reason);
    };
    const renew = () => {
        if (!owner) return;
        const identity = owner;
        renewed = now();
        timers.clearTimeout(leaseTimer);
        leaseTimer = timers.setTimeout(() => lose(identity, "offline"), leaseMs);
    };
    const beat = async identity => {
        if (owner !== identity || probing === identity || now() - renewed < idleMs) return;
        probing = identity;
        try {
            const verdict = await probe(identity);
            if (owner !== identity) return;
            if (verdict === true) renew();
            else if (typeof verdict === "string") lose(identity, verdict);
        } catch {
            // Transient: only the lease timer decides that the connection is gone.
        } finally {
            if (probing === identity) probing = null;
        }
    };
    return {
        start(identity) {
            stop();
            owner = Object.freeze({ ...identity });
            renew();
            const current = owner;
            beatTimer = timers.setInterval(() => void beat(current), heartbeatMs);
            return current;
        },
        renew,
        stop,
        get identity() { return owner; },
    };
}

// Where the Book link stands, in the order it loads. null: between two sentences,
// where the last status still holds.
export function readerLinkStatus(result, { synced = false, speech = false } = {}) {
    const status = (state, text) => ({ state, text });
    if (result.reader_state === "stopped") return status("stopped", "LocalReader is not running");
    if (result.reader_state === "starting") return status("starting", "LocalReader starting...");
    if (result.reader_state === "error") return status("error", result.playback?.error || "LocalReader could not start");
    if (result.transitioning) return null;
    const { book, engine, error } = result.reader || {};
    if (book === "starting") return status("starting", "LocalReader starting...");
    if (book === "stalled") return status("waiting", "Waiting for LocalReader...");
    if (book === "none") return status("no-book", "Open a book in LocalReader");
    if (book === "loading") return status("book", "Loading book...");
    if (book === "failed") return status("no-book", "LocalReader could not open the book");
    if (!result.current) return status("no-sentence", "Select a sentence in LocalReader");
    if (!synced) return status("connecting", "Connecting to LocalReader...");
    if (speech && engine === "loading") return status("engine", "Loading Kokoro voice...");
    if (speech && engine === "failed") return status("error", error || "Kokoro could not load");
    return status("synced", "Synced with LocalReader");
}

// Exponential retry for a page that cannot be mapped. Scoped to the Reader
// connection that served it: a replacement Reader starts with a clean slate.
export function createPageBackoff({ baseMs = 1000, maxMs = 30000, now = () => performance.now() } = {}) {
    let failed = null;
    const same = (connection, key) => failed && failed.connection === connection && failed.key === key;
    return {
        waitMs(connection, key) { return same(connection, key) ? Math.max(0, failed.retryAt - now()) : 0; },
        fail(connection, key) {
            const attempts = same(connection, key) ? failed.attempts + 1 : 1;
            failed = { connection, key, attempts, retryAt: now() + Math.min(maxMs, baseMs * 2 ** attempts) };
            return failed.retryAt - now();
        },
        reset() { failed = null; },
        get attempts() { return failed?.attempts ?? 0; },
    };
}

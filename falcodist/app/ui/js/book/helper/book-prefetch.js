// One bounded RAM queue. It prepares possible outlines, never UI/input state.
// Resolver templates are forward-verified again with the actual formatter.
const contextKey = context => JSON.stringify([context.start, context.end, context.phrase_ends, context.preference, context.phrase_mode]);
export class BookHelperPrefetch {
    constructor(getResolver) { this.getResolver = getResolver; this.scope = null; this.queue = []; this.seen = new Set(); }
    schedule(contexts, scope) {
        if (scope !== this.scope) { this.cancel(); this.scope = scope; this.seen = new Set(); }
        this.queue = contexts.slice(0, 20);
        if (this.job?.current && !this.queue.some(context => contextKey(context) === this.job.current.key))
            this.job.current.controller.abort();
        if (!this.job && this.queue.length) {
            const job = { controller: new AbortController() };
            this.job = job;
            // Start outside the live stroke handler, sharing the dictionary build.
            this.timer = setTimeout(() => { this.timer = null; void this.run(job); }, 0);
        }
    }
    async run(job) {
        try {
            const resolver = await this.getResolver();
            if (!resolver || typeof resolver.prefetch !== "function") return;
            while (this.job === job && !job.controller.signal.aborted && this.queue.length) {
                const context = this.queue.shift(), key = contextKey(context);
                if (this.seen.has(key)) continue;
                const current = { key, controller: new AbortController() };
                job.current = current;
                const retire = () => current.controller.abort();
                job.controller.signal.addEventListener("abort", retire, { once: true });
                try {
                    const result = await resolver.prefetch(context, { signal: current.controller.signal });
                    if (!current.controller.signal.aborted && result?.available !== false) {
                        this.seen.add(key);
                        if (this.seen.size > 128) this.seen.delete(this.seen.values().next().value);
                    }
                } catch (error) {
                    if (error.name !== "AbortError") this.error = String(error.message || error);
                } finally {
                    job.controller.signal.removeEventListener("abort", retire);
                    if (job.current === current) job.current = null;
                }
                // Cached/exact lookups can resolve entirely in microtasks.
                // Let input and paint run before preparing the next word.
                if (this.queue.length) await new Promise(resolve => setTimeout(resolve, 0));
            }
        } catch (error) {
            if (error.name !== "AbortError") this.error = String(error.message || error);
        } finally { if (this.job === job) this.job = null; }
    }
    cancel() {
        clearTimeout(this.timer); this.timer = null; this.job?.controller.abort();
        this.job = null; this.queue = []; this.seen = new Set(); this.scope = null;
    }
}

// A newer state supersedes an uncertain request. Sequence numbers make late delivery harmless.
export function createPracticeStatusChannel({ request, temporaryFailure, onHold = () => {}, trace = () => {} }) {
    let sequence = 0, latest = null;
    const cancel = () => {
        if (!latest) return;
        latest.cancelled = true;
        latest.controller?.abort();
        clearTimeout(latest.retry);
        latest.resolve(false);
        latest = null;
    };
    return {
        cancel,
        reset() { cancel(); sequence = 0; },
        publish(status) {
            cancel();
            const body = { ...status, sequence: ++sequence };
            const record = { body, cancelled: false, controller: null, retry: null, resolve: null };
            latest = record;
            return new Promise((resolve, reject) => {
                record.resolve = resolve;
                const send = async () => {
                    if (record.cancelled) return;
                    record.controller = new AbortController();
                    const timeout = setTimeout(() => record.controller.abort(), 2000);
                    try {
                        trace("practice_status_post", body);
                        const response = await request(body, record.controller.signal);
                        if (!record.cancelled) {
                            trace("practice_status_received", body);
                            resolve(response.status === "accepted");
                        }
                    } catch (error) {
                        if (record.cancelled) return;
                        trace("practice_status_failed", body, error);
                        if (!temporaryFailure(error)) { reject(error); return; }
                        onHold();
                        if (!record.cancelled) record.retry = setTimeout(send, 350);
                    } finally { clearTimeout(timeout); }
                };
                void send();
            });
        },
    };
}

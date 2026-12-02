export const API_URL = "";

async function responseError(res) {
    const payload = await res.json().catch(() => ({}));
    const detail = payload?.detail ?? payload?.error;
    let message = typeof detail === "string" ? detail : "";
    if (Array.isArray(detail)) {
        message = detail.map(issue => {
            if (typeof issue?.msg !== "string") return "";
            const location = Array.isArray(issue.loc) ? issue.loc : [];
            const path = (location[0] === "body" ? location.slice(1) : location).join(".");
            return path ? `${path}: ${issue.msg}` : issue.msg;
        }).filter(Boolean).join("; ");
        if (message) message = `Request failed (${res.status}): ${message}`;
    }
    return Object.assign(new Error(message || `Request failed: ${res.status}`), { status: res.status, detail });
}

export async function fetchJSON(endpoint, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.body && typeof options.body === "string" && !headers["Content-Type"]) {
        headers["Content-Type"] = "application/json";
    }
    const res = await fetch(`${API_URL}${endpoint}`, { ...options, headers });
    if (!res.ok) throw await responseError(res);
    return await res.json();
}

export async function fetchBlob(endpoint, options = {}) {
    const res = await fetch(`${API_URL}${endpoint}`, options);
    if (!res.ok) throw await responseError(res);
    return await res.blob();
}

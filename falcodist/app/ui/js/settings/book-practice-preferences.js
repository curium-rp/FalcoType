import { getZone } from "../core/settings-zones.js";

// Book's run and drawer settings as one object (book.run + book.drawer, no
// shared keys). "book-settings-change" carries it whenever either zone changes.
export function getBookPracticeSettings() {
    return { ...getZone("book.drawer"), ...getZone("book.run") };
}

if (typeof document !== "undefined") document.addEventListener("settings-change", event => {
    if (event.detail.zone === "book.run" || event.detail.zone === "book.drawer")
        document.dispatchEvent(new CustomEvent("book-settings-change", { detail: getBookPracticeSettings() }));
});

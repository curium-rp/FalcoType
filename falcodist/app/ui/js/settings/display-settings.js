import { state } from "../core/state.js";
import { getZone, previewZone, saveZone } from "../core/settings-zones.js";
import { showToast } from "../core/ui.js";

// The Ruby menu edits the active mode's feedback zone (practice.feedback or
// book.feedback). Renderers read the zone and repaint on settings-change.
export const feedbackZone = () => state.bookPractice ? "book.feedback" : "practice.feedback";

const FIELDS = [["rubyInputToggle", "input_ruby"], ["rubyHighlightToggle", "ruby_highlight"], ["rubyGapRange", "ruby_gap"], ["blurWordsToggle", "blur_words"]];

let initialized = false;
export function initDisplaySettings() {
    if (initialized) return;
    initialized = true;
    const paint = () => {
        const zone = feedbackZone(), s = getZone(zone);
        for (const [id, key] of FIELDS) {
            const el = document.getElementById(id);
            if (!el) continue;
            if (el.type === "checkbox") el.checked = s[key];
            else el.value = String(s[key]);
        }
        const badge = document.getElementById("stenoProfileBadge");
        if (badge) badge.textContent = zone === "book.feedback" ? "Book" : "Practice";
        const gap = document.getElementById("rubyGapVal");
        if (gap) gap.textContent = `${s.ruby_gap}px`;
    };
    for (const [id, key] of FIELDS) document.getElementById(id)?.addEventListener("change", event => {
        const el = event.target;
        const value = el.type === "checkbox" ? el.checked : Number(el.value);
        saveZone(feedbackZone(), { [key]: value })
            .catch(error => showToast(error.message || "Could not save stroke feedback", "error"));
    });
    // Dragging shows the space on the text; releasing saves it.
    document.getElementById("rubyGapRange")?.addEventListener("input", event =>
        previewZone(feedbackZone(), { ruby_gap: Number(event.target.value) }));
    document.addEventListener("book-practice-change", paint);
    document.addEventListener("settings-change", event => {
        if (event.detail.zone === feedbackZone()) paint();
    });
    paint();
}

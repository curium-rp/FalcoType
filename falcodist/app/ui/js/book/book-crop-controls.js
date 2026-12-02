// Book's Crop menu (book.display): margins, display crop and the auto-scroll band
// or line. Sliders preview while dragged and save on release.
import { getZone, saveZone, previewZone } from "../core/settings-zones.js";
import { showToast } from "../core/ui.js";

function save(partial) {
    saveZone("book.display", partial).catch(error => showToast(error.message || "Could not save Book settings", "error"));
}

function paintCrop() {
    const crop = getZone("book.display");
    for (const input of document.querySelectorAll("#bookCutControls input")) {
        if (document.activeElement === input) continue;
        input.value = crop[input.dataset.key];
        input.closest(".typo-margin-side").querySelector("output").textContent = `${input.value}%`;
    }
    document.getElementById("bookMarginsLink")?.classList.toggle("active", crop.margins_linked);
    for (const button of document.querySelectorAll("[data-book-follow]")) {
        const on = button.dataset.bookFollow === crop.scroll_follow;
        button.classList.toggle("active", on); button.setAttribute("aria-pressed", String(on));
    }
    const followLine = crop.scroll_follow === "line";
    document.getElementById("bookScrollBand")?.toggleAttribute("hidden", followLine);
    document.getElementById("bookScrollLineRow")?.toggleAttribute("hidden", !followLine);
}

// One Crop slider: previews while dragging, saves on release.
function cropSlider(id, key, letter, label, max = 100) {
    const side = document.createElement("label"); side.className = "typo-margin-side";
    const name = document.createElement("span"); name.className = "typo-margin-letter"; name.textContent = letter;
    const input = document.createElement("input"); input.type = "range"; input.min = "0"; input.max = String(max); input.step = "1";
    input.className = "w-full h-1.5 bg-zinc-800 rounded-lg appearance-none cursor-pointer accent-blue-600";
    input.id = id; input.dataset.key = key; input.setAttribute("aria-label", label);
    const output = document.createElement("output");
    output.htmlFor = id; output.className = "text-blue-400 font-mono typo-margin-val";
    const values = () => {
        const crop = getZone("book.display");
        const edge = key.match(/^(display|scroll)_crop_(top|bottom)$/);
        // Stop at the limit instead of rejecting a band that hides everything.
        if (edge) input.value = Math.min(Number(input.value), 99 - crop[`${edge[1]}_crop_${edge[2] === "top" ? "bottom" : "top"}`]);
        output.textContent = `${input.value}%`;
        const value = Number(input.value);
        return key.startsWith("margin_") && crop.margins_linked ? { margin_left: value, margin_right: value } : { [key]: value };
    };
    input.addEventListener("input", () => previewZone("book.display", values()));
    input.addEventListener("change", () => save(values()));
    side.append(name, input, output);
    return side;
}
function cropGroup(title, ...children) {
    const fieldset = document.createElement("fieldset"); fieldset.className = "book-cut-group";
    const legend = document.createElement("legend"); legend.className = "book-cut-legend"; legend.textContent = title;
    fieldset.append(legend, ...children);
    return fieldset;
}

function cropPair(...sliders) {
    const pair = document.createElement("div"); pair.className = "typo-margin-pair";
    pair.append(...sliders);
    return pair;
}

function buildCropControls(cuts) {
    const link = document.createElement("button"); link.type = "button"; link.id = "bookMarginsLink"; link.className = "typo-pp-btn";
    link.textContent = "L=R"; link.title = "Keep left and right margins equal";
    link.addEventListener("click", () => {
        const { margins_linked: linked, margin_left: left } = getZone("book.display");
        save({ margins_linked: !linked, ...(linked ? {} : { margin_right: left }) });
    });
    const margins = cropGroup("L/R margins", cropPair(
        cropSlider("bookMarginLeft", "margin_left", "L", "Left margin", 35),
        cropSlider("bookMarginRight", "margin_right", "R", "Right margin", 35)));
    margins.querySelector("legend").append(link);
    const display = cropGroup("Display crop", cropPair(
        cropSlider("bookDisplayTopCut", "display_crop_top", "T", "Display crop top"),
        cropSlider("bookDisplayBottomCut", "display_crop_bottom", "B", "Display crop bottom")));
    const band = cropPair(
        cropSlider("bookScrollTopCut", "scroll_crop_top", "T", "Scroll band top"),
        cropSlider("bookScrollBottomCut", "scroll_crop_bottom", "B", "Scroll band bottom"));
    band.id = "bookScrollBand";
    const line = cropPair(cropSlider("bookScrollLine", "scroll_line_percent", "Y", "Scroll line position"));
    line.id = "bookScrollLineRow";
    const scroll = cropGroup("Auto-scroll", band, line);
    const follow = document.createElement("span"); follow.className = "book-cut-choice";
    for (const [value, text, title] of [["band", "Band", "Scroll when the caret leaves the band"], ["line", "Line", "Keep the caret on one line"]]) {
        const button = document.createElement("button"); button.type = "button"; button.className = "typo-pp-btn";
        button.dataset.bookFollow = value; button.textContent = text; button.title = title;
        button.addEventListener("click", () => save({ scroll_follow: value }));
        follow.append(button);
    }
    scroll.querySelector("legend").append(follow);
    cuts.append(margins, display, scroll);
}

export function initBookCropControls() {
    const cuts = document.getElementById("bookCutControls");
    if (!cuts || cuts.children.length) return;
    buildCropControls(cuts);
    document.addEventListener("settings-change", event => { if (event.detail.zone === "book.display") paintCrop(); });
    paintCrop();
}

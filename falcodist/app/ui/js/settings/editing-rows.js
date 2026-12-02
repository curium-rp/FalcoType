// Delete correct words and Skip words: one pair of rows for both mode drawers.
// Each drawer marks their place with <template data-editing-rows="<mode>">
// (data-tag: the row element, "li" in Practice's list). The rows save to
// <mode>.drawer, share their help text, and follow one rule
// (shared/word-editing.js). Imported first by app.js, so the rows exist
// before help buttons and setting controls are wired.
const ROWS = [
    { key: "delete_correct_words", id: "DeleteWordsLabel", label: "Delete correct words", major: true },
    { key: "skip_words", id: "SkipWordsLabel", label: "Skip words", major: false },
];

function row(mode, tag, { key, id, label, major }) {
    const item = document.createElement(tag);
    item.className = major ? "lesson-setting lesson-setting--major" : "lesson-setting";
    const labelId = `${mode}${id}`;
    const head = document.createElement("span");
    head.className = "setting-label-help";
    const name = document.createElement("span");
    name.id = labelId; name.textContent = label;
    const help = document.createElement("button");
    help.type = "button"; help.className = "setting-help-btn"; help.textContent = "?";
    help.dataset.helpKey = `help.${key}`; help.title = "Help"; help.setAttribute("aria-label", `About ${label}`);
    head.append(name, help);
    const group = document.createElement("div");
    group.className = "segmented-setting"; group.setAttribute("role", "group"); group.setAttribute("aria-labelledby", labelId);
    for (const value of ["off", "on"]) {
        const button = document.createElement("button");
        button.type = "button"; button.textContent = value === "on" ? "On" : "Off";
        button.dataset.setting = `${mode}.drawer.${key}`; button.dataset.settingValue = value;
        button.setAttribute("aria-pressed", "false");
        group.append(button);
    }
    item.append(head, group);
    return item;
}

for (const slot of document.querySelectorAll("template[data-editing-rows]")) {
    const mode = slot.dataset.editingRows, tag = slot.dataset.tag || "div";
    slot.replaceWith(...ROWS.map(spec => row(mode, tag, spec)));
}

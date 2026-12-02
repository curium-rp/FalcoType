// Application adapter: settings and subscriptions stay outside steno/.
import * as stenoViews from "../steno/board.js";
import { getZone } from "../core/settings-zones.js";
import { getCustomLayoutConfig, onCustomLayoutChange } from "../settings/customize.js";
import { alternativeStrokesMode, attachAlternativesMenu } from "./alt-strokes-menu.js";
let _lastRenderState = null;
// The steno board library takes its own option names; a mode's board zone
// (practice.board or book.board) fills them.
export function boardDisplay(zone = "practice.board") {
    const board = getZone(zone);
    return { diagram_size: board.board_size, split_layout: board.split, split_distance: board.split_distance };
}
export function renderStenoBoardInto(tip, list, view, options = {}) {
    const state = tip?.id === "practiceStrokeTip" && view?.hint ? { ...view, hint_button_id: "practiceShowHintBtn" } : view;
    return stenoViews.renderStenoBoardInto(tip, list, state, { display: boardDisplay(), customLayout: getCustomLayoutConfig(), document, ...options });
}
export function renderReplayBoard(target, frame, step = frame?.step || 0, options = {}) {
    return stenoViews.renderReplayBoard(target, frame, step, { display: boardDisplay(), customLayout: getCustomLayoutConfig(), document, ...options });
}
export function renderStenoBoard(view) {
    _lastRenderState = view;
    const alts = document.getElementById("practiceStrokeAlts");
    attachAlternativesMenu(alts);
    renderStenoBoardInto(document.getElementById("practiceStrokeTip"), alts, view,
        { showAlternatives: alternativeStrokesMode() !== "off" });
}
if (typeof document !== "undefined") {
    document.addEventListener("reader-typography", event => {
        if (event.detail?.profile !== "book" && _lastRenderState) renderStenoBoard(_lastRenderState);
    });
    document.addEventListener("settings-change", event => {
        if ((event.detail.zone === "app.view" || event.detail.zone === "practice.board") && _lastRenderState) renderStenoBoard(_lastRenderState);
    });
}
onCustomLayoutChange(() => { if (_lastRenderState && !_lastRenderState.empty) renderStenoBoard(_lastRenderState); });

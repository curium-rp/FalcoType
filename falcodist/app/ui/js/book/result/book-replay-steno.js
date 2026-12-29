import { BookFeedback, BookFeedbackView } from "../feedback/book-feedback.js";
import { characters } from "../book-typing-run.js";

// Freeze the already accepted live annotation. Replay must not run reverse
// lookup again or borrow the dictionary/settings of a later session.
export function captureStenoReplayFeedback(model, tape = null) {
    if (model.source !== "steno") return null;
    const annotation = model.annotation;
    const row = tape && model.rows.get(tape.stroke_id);
    const grade = model.linked && row?.active && row.id === model.raw?.strokeId && row.seq === tape.seq &&
        row.text === tape.actual && row.grade?.expected === tape.expected && row.grade?.state === (tape.isMiss ? "mistake" : "progress") ? {
            stroke_id: tape.stroke_id, seq: tape.seq, actual: tape.actual, expected: tape.expected,
            isMiss: !!tape.isMiss, isPartial: !!tape.isPartial,
        } : null;
    return { target_id: model.id, revision: model.revision, mode: model.mode,
        annotation: annotation ? { word: annotation.word && { ...annotation.word }, anchor: annotation.anchor,
            continuing: !!annotation.continuing, ...(annotation.command ? { command: true } : {}),
            strokes: annotation.strokes.map(stroke => ({ ...stroke })) } : null,
        grade, ...(model.neutralStrokes?.size ? { neutral_strokes: [...model.neutralStrokes] } : {}) };
}

// Detached journals without captured grades can still show literal actual
// output. Their neutral Ruby never guesses which physical key was wrong.
export class StenoReplayFeedback {
    constructor(target) {
        this.model = new BookFeedback(); this.model.select(target.text, target.id, target.offset);
        this.model.punctuationMode = target.settings?.punctuation_mode || "strict";
        this.model.allowSkipWords = target.settings?.allow_skip_words === true;
        this.value = null;
    }
    observe(event) {
        this.model.observe(event.type === "stroke" ? { kind: "stroke", detail: event.detail } :
            { kind: "input", before: event.before, after: event.after, source: event.source, input_kind: event.input_kind, detail: event.detail });
        this.value = event.feedback || captureStenoReplayFeedback(this.model);
    }
}

// Share live Book's Ruby positioning/clearance, while owning no input, helper,
// translator or device subscription. The caller owns reflow and disposal.
export function paintStenoReplay(host, article, spans, current, gap = 0) {
    const snapshot = current.feedback;
    if (!snapshot?.annotation) return { layout() {}, dispose() {} };
    const fb = new BookFeedback();
    fb.select(current.target.text, current.target.id, current.target.offset);
    fb.punctuationMode = current.target.settings?.punctuation_mode || "strict";
    const model = { annotation: snapshot.annotation, mode: snapshot.mode, offset: current.target.offset,
        typed: characters(current.typed), words: fb.words, inputKind: current.edit?.input_kind || "steno" };
    const view = new BookFeedbackView(article, article, host, model);
    const layout = () => {
        const typography = getComputedStyle(article);
        view.ruby.style.fontFamily = typography.fontFamily;
        view.ruby.style.fontSize = `${parseFloat(typography.fontSize) * .85}px`;
        view.layout(spans, true, true, gap);
    };
    layout();
    return { layout, dispose() { view.clear(); view.layer.remove(); } };
}

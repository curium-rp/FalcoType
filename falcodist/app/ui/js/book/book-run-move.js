// Where a finished or discarded run goes next. The timer, Esc and Restart all
// share this: the Reader moves first and holds TTS until typing starts.
const POSITION_MODE = { run_start: "loop", chunk_start: "loop", word: "word", next_chunk: "skip" };
export const CONTINUE_POSITION = { loop: "chunk_start", word: "word", skip: "next_chunk" };

// A chunk opens before anything is typed in it, so the timer can end just after
// the boundary. Next chunk must not pass a chunk the learner never typed, so it
// starts that chunk over. Nothing was cut mid-chunk, so its speech plays again.
// A page is no boundary: a chunk carried onto one was opened on an earlier page.
export function chunkUntouched({ started, typedLength, typingOffset, chunk, head, position }) {
    return started && !typedLength && !typingOffset && chunk?.kind === "text" && !!head && !!position &&
        head.page_index === position.page_index && head.sentence_index === position.sentence_index;
}

export function planRunMove(requested, { terminal, runStart, runStartCursor, cursor, sourceRevision, operation = crypto.randomUUID() }) {
    const position = requested === "next_chunk" && terminal.chunk_untouched ? "chunk_start" : requested;
    const fromStart = position === "run_start";
    const word_complete = position === "word" && terminal.word_complete;
    const shared = { operation_id: operation, mode: POSITION_MODE[position], chunk: terminal.chunk, cursor: terminal.cursor, word_complete };
    // The Reader keeps an expired run's time cut separate from other run actions.
    const manual = fromStart || terminal.reason !== "time_limit";
    return { manual,
        intent: { ...shared, head: fromStart ? runStart : terminal.head },
        ...(manual ? { action: { operation_id: operation, run_id: terminal.id, action: position, chunk: terminal.chunk, cursor: terminal.cursor,
            ...(position === "chunk_start" ? { head: terminal.head } : {}), word_complete } } : {}),
        offset: fromStart ? runStart.grapheme_offset : position === "word" && !word_complete ? terminal.word_offset : 0,
        cursor: fromStart ? runStartCursor : cursor, sourceRevision, busy: false };
}

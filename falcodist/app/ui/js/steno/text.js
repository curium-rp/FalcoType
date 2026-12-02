// @ts-check
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** @param {unknown} text @returns {string[]} */
export const helperCharacters = text => [...segmenter.segment(String(text ?? "").normalize("NFC"))].map(part => part.segment);

// One target per owner; release it instead of accumulating chapter copies.
export class HelperTextCache {
    /** @type {string | undefined} */ text;
    /** @type {string[] | undefined} */ value;
    /** @param {string} text @returns {string[]} */
    characters(text) {
        if (!this.value || text !== this.text) { this.text = text; this.value = helperCharacters(text); }
        return this.value;
    }
    clear() { this.text = this.value = undefined; }
}

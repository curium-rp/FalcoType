import { renderStrokeDiagrams as renderDiagram } from "../steno/diagram.js";
import { getCustomLayoutConfig } from "../settings/customize.js";
export { KEY_QWERTY_MAP, mapBriefToAmericanKeys, strokeParts, diffKeyTones } from "../steno/diagram.js";
export function renderStrokeDiagrams(outline, size = 1, options = {}) {
    return renderDiagram(outline, size, { ...options, customLayout: options.customLayout || getCustomLayoutConfig() });
}

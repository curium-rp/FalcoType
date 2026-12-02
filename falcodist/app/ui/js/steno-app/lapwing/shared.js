// Shared stroke/data helpers for the Lapwing JavaScript dictionary providers.
export const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
export const own = (object, key) => Object.hasOwn(object, key);
export const joinStroke = (left, right) => left + (right && !/[AO*EU-]/u.test(left) ? "-" : "") + right;
export const variants = Object.freeze(["", "E", "U", "EU"]);
export const attachments = Object.freeze(["", "A", "O", "AO"]);
export const repeats = Object.freeze(["", "S", "T", "TS"]);


export const state = {
    bookPractice: false,
    autoScrollEnabled: true,

    // Playback
    isPlaying: false,
    audioContext: null,
    currentAudioSource: null,
    audioBufferCache: new Map(),
    MAX_AUDIO_CACHE: 10,
    promptAudioSource: null,

    // Settings
    playerHideMode: 'always', // always | auto | manual
    wakeLockMode: 'auto', // auto | on | off
    sentenceDim: false, // false = full brightness (not dimmed)
    rules: [],
    ignoreList: [],
    engineMode: 'gpu',
    currentSearchQuery: '',
    searchDebounceTimer: null, // unused yet — keep for later (debounced library search)
    pauseSettings: { comma: 0, period: 0, spam: 0, question: 600, exclamation: 600, colon: 400, semicolon: 400 },
    behaviorSettings: { N: 0 },

    // Voices & Language
    blendEnabled: false,
    blendExpression: '',
    practiceGroup: "",
    practiceLesson: "",

    currentLangIndex: 0, // unused yet — keep for later (UI language cycling)
    currentTranslations: {}, // unused yet — keep for later (loaded locale strings)
    languages: ['en'],
    uiLanguage: 'en',
    bookLanguage: null, // BCP 47 from EPUB metadata; not the UI chrome language
    pageLanguage: null, // chapter html/body lang for the current page, if present
    defaultVoices: {
        'en': 'af_heart'
    }
};

export const UI_LANG_TO_BCP47 = { en: "en" };

export function uiLangToBcp47(code) {
    const key = String(code || "en").toLowerCase().split(/[-_]/)[0];
    return UI_LANG_TO_BCP47[key] || "en";
}

export function applyDocumentUiLang(code) {
    if (typeof document === "undefined" || !document.documentElement) return;
    document.documentElement.lang = uiLangToBcp47(code);
}

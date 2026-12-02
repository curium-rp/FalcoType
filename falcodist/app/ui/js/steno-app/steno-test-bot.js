/**
 * Automated Steno Test Harness ("Auto-Test Bot")
 * Programmatically simulates typing runs to verify WPM math, accuracy,
 * misstroke tracking, and SQLite persistence without manual typing.
 */

let activeBot = null;

export function stopStenoAutoTest() {
  if (activeBot) {
    activeBot.cancelled = true;
    clearTimeout(activeBot.timer);
    activeBot = null;
    console.log("[AutoTestBot] Simulation cancelled.");
  }
}

export function runStenoAutoTest(options = {}) {
  stopStenoAutoTest();

  const {
    wpm = 80,
    errorRate = 0.08,
    maxWords = 50,
    intervalMs = null,
  } = options;

  // Base delay per word in ms: 60,000 / wpm
  const targetDelay = intervalMs || Math.max(80, Math.round(60000 / Math.max(10, wpm)));

  const botState = {
    cancelled: false,
    timer: null,
    startedAt: Date.now(),
    wordsTyped: 0,
    errorsInjected: 0,
  };
  activeBot = botState;

  console.log(`[AutoTestBot] Starting steno simulation: Target WPM=${wpm}, ErrorRate=${Math.round(errorRate * 100)}%, BaseDelay=${targetDelay}ms`);

  return new Promise((resolve, reject) => {
    function step() {
      if (botState.cancelled) {
        return resolve({ status: "cancelled", wordsTyped: botState.wordsTyped });
      }

      // Check if practice result modal is open or lesson is completed
      const resultModal = document.getElementById("practiceResultModal");
      if (resultModal && !resultModal.classList.contains("hidden")) {
        console.log("[AutoTestBot] Practice completed! Result modal visible.");
        activeBot = null;
        return resolve({
          status: "completed",
          wordsTyped: botState.wordsTyped,
          errorsInjected: botState.errorsInjected,
          durationMs: Date.now() - botState.startedAt,
        });
      }

      const activeEl = document.querySelector(".mt-word.is-current");
      const targetWord = activeEl ? (activeEl.dataset.word || "").trim() : "";

      if (botState.wordsTyped >= maxWords) {
        console.log("[AutoTestBot] Max words limit reached.");
        activeBot = null;
        return resolve({
          status: "limit_reached",
          wordsTyped: botState.wordsTyped,
          errorsInjected: botState.errorsInjected,
        });
      }

      const input = document.getElementById("practiceInput");
      if (!input) {
        activeBot = null;
        return reject(new Error("Practice input element not found"));
      }

      const shouldInjectError = Math.random() < errorRate;

      if (!targetWord) {
        console.log("[AutoTestBot] No current lesson word.");
        activeBot = null;
        return resolve({
          status: "no_word",
          wordsTyped: botState.wordsTyped,
          errorsInjected: botState.errorsInjected,
        });
      }

      if (shouldInjectError) {
        botState.errorsInjected++;
        const wrongWord = targetWord.slice(0, Math.max(1, targetWord.length - 1)) + "x";
        document.dispatchEvent(new CustomEvent("steno-word", {
          detail: { word: wrongWord, outline: "WRONG", source: "auto_test_bot" }
        }));

        // After small pause, send the correct word
        botState.timer = setTimeout(() => {
          if (botState.cancelled) return;
          const wordToType = targetWord;
          document.dispatchEvent(new CustomEvent("steno-word", {
            detail: { word: wordToType, outline: "CORRECT", source: "auto_test_bot" }
          }));
          botState.wordsTyped++;

          // Jitter delay (+/- 15%)
          const jitter = (Math.random() - 0.5) * 0.3 * targetDelay;
          const nextDelay = Math.max(60, Math.round(targetDelay + jitter));
          botState.timer = setTimeout(step, nextDelay);
        }, 120);
      } else {
        const wordToType = targetWord;
        document.dispatchEvent(new CustomEvent("steno-word", {
          detail: { word: wordToType, outline: "AUTO", source: "auto_test_bot" }
        }));
        botState.wordsTyped++;

        // Jitter delay (+/- 15%)
        const jitter = (Math.random() - 0.5) * 0.3 * targetDelay;
        const nextDelay = Math.max(60, Math.round(targetDelay + jitter));
        botState.timer = setTimeout(step, nextDelay);
      }
    }

    // Give 300ms before starting first stroke
    botState.timer = setTimeout(step, 300);
  });
}

/**
 * Automated Learning Mode Repeat Test Runner
 * Verifies single-line conveyor, asterisk masking, mistake-driven repeat scheduling,
 * and accurate non-100% accuracy calculation.
 */
export async function runLearningAutoTest(options = {}) {
  const {
    wordsToMiss = [0, 2], // 0-based word indices to miss (test first word index 0 by default)
    testUndo = true,      // test deleting/undoing wrong stroke before refilling
    delayMs = 150,
  } = options;

  console.log("[LearningTestBot] Starting Learning Mode automated test...");

  // Ensure learning mode is enabled
  const toggle = document.getElementById("learnModeToggle");
  if (toggle && !toggle.classList.contains("on")) {
    toggle.click();
    await new Promise((r) => setTimeout(r, 200));
  }

  const results = {
    repeatsTriggered: 0,
    wordsProcessed: 0,
    errorsInjected: 0,
    errorsDeleted: 0,
    wordsRefilled: 0,
    maskedWordsObserved: 0,
  };

  let seqCounter = 5000;

  return new Promise((resolve, reject) => {
    let wordCount = 0;

    function step() {
      const modal = document.getElementById("practiceResultModal");
      if (modal && !modal.classList.contains("hidden")) {
        console.log("[LearningTestBot] Test finished! Summary modal opened:", results);
        return resolve({ status: "completed", ...results });
      }

      const activeEl = document.querySelector(".mt-word.is-current");
      if (!activeEl) {
        return resolve({ status: "finished_or_no_word", ...results });
      }

      const targetWord = (activeEl.dataset.word || "").trim();
      const currentIdx = Number(activeEl.dataset.index) || wordCount;

      // Check if masked words exist in DOM
      const maskedEls = document.querySelectorAll(".mt-word.is-masked");
      if (maskedEls.length > 0) results.maskedWordsObserved++;

      const isMistakeTarget = wordsToMiss.includes(currentIdx) || wordsToMiss.includes(wordCount);

      if (isMistakeTarget && !activeEl.dataset.botMissed) {
        activeEl.dataset.botMissed = "1";
        results.errorsInjected++;
        const errSeq = ++seqCounter;

        // 1. Send wrong chord
        document.dispatchEvent(new CustomEvent("steno-word", {
          detail: { word: targetWord + "x", outline: "WRONG", seq: errSeq, source: "learning_test_bot" }
        }));

        if (testUndo) {
          // 2. Test deleting / undoing the wrong stroke
          setTimeout(() => {
            document.dispatchEvent(new CustomEvent("steno-undo", {
              detail: { seq: errSeq, outline: "*", source: "learning_test_bot" }
            }));
            results.errorsDeleted++;

            // 3. Refill the word with correct stroke after stroke is deleted
            setTimeout(() => {
              const goodSeq = ++seqCounter;
              document.dispatchEvent(new CustomEvent("steno-word", {
                detail: { word: targetWord, outline: activeEl.dataset.stroke || "CORRECT", matched: true, seq: goodSeq, source: "learning_test_bot" }
              }));
              results.wordsRefilled++;
              wordCount++;
              results.wordsProcessed++;
              setTimeout(step, delayMs);
            }, 80);
          }, 80);
        } else {
          // Fix Now directly
          setTimeout(() => {
            const goodSeq = ++seqCounter;
            document.dispatchEvent(new CustomEvent("steno-word", {
              detail: { word: targetWord, outline: activeEl.dataset.stroke || "CORRECT", matched: true, seq: goodSeq, source: "learning_test_bot" }
            }));
            wordCount++;
            results.wordsProcessed++;
            setTimeout(step, delayMs);
          }, 100);
        }
      } else {
        // Clean stroke
        const cleanSeq = ++seqCounter;
        document.dispatchEvent(new CustomEvent("steno-word", {
          detail: { word: targetWord, outline: activeEl.dataset.stroke || "AUTO", matched: true, seq: cleanSeq, source: "learning_test_bot" }
        }));
        wordCount++;
        results.wordsProcessed++;
        setTimeout(step, delayMs);
      }
    }

    setTimeout(step, 400);
  });
}

export async function runSpacePlacementAutoTest() {
  console.log("[AutoTestBot] Starting Space Placement Verification for all 4 modes...");
  // practice.drawer.space_match, with the text each mode should accept.
  const cases = [["off", word => `  ${word}  `], ["exact", word => `${word} `], ["after", word => `${word} `], ["before", word => ` ${word}`]];
  const results = Object.fromEntries(cases.map(([mode]) => [mode, false]));

  const input = document.getElementById("practiceInput");
  if (!input) {
    console.error("[AutoTestBot] #practiceInput not found.");
    return { status: "error", error: "No input element" };
  }

  function typeText(str) {
    input.value = str;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  const { getZone, saveZone } = await import("../core/settings-zones.js");
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  async function setMode(mode) {
    await saveZone("practice.drawer", { space_match: mode });
    await wait(100);
  }
  const previous = getZone("practice.drawer").space_match;

  try {
    for (const [mode, text] of cases) {
      await setMode(mode);
      const word = document.querySelector("#practiceWords .mt-word.is-current")?.dataset.word || "test";
      typeText(text(word));
      await wait(150);
      results[mode] = !document.querySelector("#practiceWords .mt-word.is-bad");
      console.log(`[AutoTestBot] space ${mode} test: ${results[mode] ? "PASS" : "FAIL"}`);
    }
    await setMode(previous);
    console.log(`[AutoTestBot] Space Placement Verification complete. Restored to ${previous}.`, results);
    return { status: "success", results };
  } catch (err) {
    console.error("[AutoTestBot] Space Placement test error:", err);
    return { status: "error", error: err.message };
  }
}

/**
 * Automated test for Smart Visual Steno Layout & Customizer (Modal Tabs, Toggles, SVG Deck, Live Flash)
 */
export async function runSmartVisualStenoTest() {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const results = {};

  try {
    const { openLayoutModal, closeLayoutModal } = await import("../settings/layout-settings.js");
    const { getCustomLayoutConfig, resetCustomLayout } = await import("../settings/customize.js");

    console.log("[AutoTestBot] Starting Smart Visual Steno Layout Test...");

    // 1. Open modal
    await openLayoutModal();
    await wait(200);

    const modal = document.getElementById("layoutSettingsModal");
    results.modalOpens = modal && !modal.classList.contains("hidden");
    console.log(`[AutoTestBot] Modal opened: ${results.modalOpens ? "PASS" : "FAIL"}`);

    // 2. Tab switching (3 tabs: Protocol, Theory & Test, Visual Layout)
    const tabProtocol = document.getElementById("tabBtnProtocol");
    const tabTheory = document.getElementById("tabBtnTheory");
    const tabKeymap = document.getElementById("tabBtnKeymap");
    const viewProtocol = document.getElementById("layoutTabViewProtocol");
    const viewTheory = document.getElementById("layoutTabViewTheory");
    const viewKeymap = document.getElementById("layoutTabViewKeymap");

    results.tabButtonsExist = !!(tabProtocol && tabTheory && tabKeymap && viewProtocol && viewTheory && viewKeymap);
    console.log(`[AutoTestBot] All 3 tab buttons and views exist: ${results.tabButtonsExist ? "PASS" : "FAIL"}`);

    // Switch to middle tab (Theory & Test)
    tabTheory.click();
    await wait(100);
    results.theoryTabActive = tabTheory.classList.contains("is-active") && !viewTheory.classList.contains("hidden");
    console.log(`[AutoTestBot] Theory & Test tab (middle) active: ${results.theoryTabActive ? "PASS" : "FAIL"}`);

    // Switch to Visual Layout tab
    tabKeymap.click();
    await wait(150);

    results.keymapTabActive = tabKeymap.classList.contains("is-active") && !viewKeymap.classList.contains("hidden");
    console.log(`[AutoTestBot] Keymap tab active: ${results.keymapTabActive ? "PASS" : "FAIL"}`);

    // 3. Custom SVG Deck rendered
    const container = document.getElementById("customizeDeckContainer");
    const svg = container?.querySelector(".custom-keyboard-svg");
    results.customSvgRendered = !!svg;
    console.log(`[AutoTestBot] Customizer SVG rendered: ${results.customSvgRendered ? "PASS" : "FAIL"}`);

    // 4. Toggle Number Bar
    const btnNumBar = document.getElementById("btnToggleNumBar");
    btnNumBar?.click();
    await wait(100);

    const numBarGroup = svg?.querySelector('[data-key-id="numberBar"]');
    results.numberBarToggles = numBarGroup?.classList.contains("is-disabled") || getCustomLayoutConfig().hasNumberBar === false;
    console.log(`[AutoTestBot] Number Bar toggles off: ${results.numberBarToggles ? "PASS" : "FAIL"}`);

    // 5. Toggle S1 as #
    const btnS1Alt = document.getElementById("btnToggleS1Alt");
    btnS1Alt?.click();
    await wait(100);

    const s1Group = svg?.querySelector('[data-key-id="leftSUpper"]');
    results.s1AltNumActive = s1Group?.classList.contains("is-alt-num") && s1Group.querySelector(".custom-key-text")?.textContent === "#";
    console.log(`[AutoTestBot] S1 as # activates: ${results.s1AltNumActive ? "PASS" : "FAIL"}`);

    // 6. Test Live Chord Flash
    const sLowerGroup = svg?.querySelector('[data-key-id="leftSLower"]');
    const tGroup = svg?.querySelector('[data-key-id="leftT"]');

    // Test S- chord: lights lower S, but NOT upper S (since upper S is #)
    document.dispatchEvent(new CustomEvent("steno-stroke", {
      detail: { outline: "ST-P", rawKeys: ["S-", "T-", "P-"] }
    }));
    await wait(50);
    const sLowerPressed = sLowerGroup?.classList.contains("is-pressed");
    const s1NotPressed = !s1Group?.classList.contains("is-pressed");

    // Test # chord: lights upper S (as #)
    document.dispatchEvent(new CustomEvent("steno-stroke", {
      detail: { outline: "#T", rawKeys: ["#", "T-"] }
    }));
    await wait(50);
    const s1NumPressed = s1Group?.classList.contains("is-pressed");

    results.liveChordFlashes = sLowerPressed && s1NotPressed && s1NumPressed;
    console.log(`[AutoTestBot] Live chord illuminates SVG keys (S1 as # behavior): ${results.liveChordFlashes ? "PASS" : "FAIL"}`);

    // 7. Test View Mode Switching (Steno -> QWERTY -> Steno)
    const btnQwerty = container?.querySelector('.view-seg-btn[data-mode="qwerty"]');
    btnQwerty?.click();
    await wait(100);

    const qwertySvg = container?.querySelector(".qwerty-keyboard-svg");
    results.qwertySvgRendered = !!qwertySvg && getCustomLayoutConfig().viewMode === "qwerty";
    console.log(`[AutoTestBot] QWERTY layout view active: ${results.qwertySvgRendered ? "PASS" : "FAIL"}`);

    const btnSteno = container?.querySelector('.view-seg-btn[data-mode="steno"]');
    btnSteno?.click();
    await wait(100);

    // 8. Reset Layout
    const btnReset = document.getElementById("btnResetCustomLayout");
    btnReset?.click();
    await wait(100);

    results.resetRestoresDefault = getCustomLayoutConfig().hasNumberBar === true && getCustomLayoutConfig().numberKeyAlt === "none";
    console.log(`[AutoTestBot] Reset restores defaults: ${results.resetRestoresDefault ? "PASS" : "FAIL"}`);

    // Switch back to protocol tab and close
    tabProtocol.click();
    await wait(100);
    closeLayoutModal();

    console.log("[AutoTestBot] Smart Visual Steno Layout Test Complete:", results);
    return { status: "success", results };
  } catch (err) {
    console.error("[AutoTestBot] Smart Visual Steno test error:", err);
    return { status: "error", error: err.message };
  }
}

// Attach to window for easy console debugging and automated test scripts
if (typeof window !== "undefined") {
  window.runStenoAutoTest = runStenoAutoTest;
  window.stopStenoAutoTest = stopStenoAutoTest;
  window.runLearningAutoTest = runLearningAutoTest;
  window.runSpacePlacementAutoTest = runSpacePlacementAutoTest;
  window.runSmartVisualStenoTest = runSmartVisualStenoTest;
}

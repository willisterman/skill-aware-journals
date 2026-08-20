/*
 * Skill-Aware Journals — a tiny Foundry VTT module that transforms journal page
 * content per *viewer* based on the skills of the User's assigned character. One
 * stored document renders differently for each player: marked spans are revealed,
 * hidden, or restyled depending on whether the viewer's character meets a skill
 * threshold. The GM can preview any viewpoint.
 *
 * Dual-mode by design:
 *   - As a Foundry module: loaded via module.json `scripts` (plain script, no
 *     ES `export`), it self-registers its hooks + CSS on load.
 *   - Evaluated inline in a console/eval context: the same file runs in a normal
 *     (non-module) context and registers idempotently.
 *
 * Client-side note: `skill-reveal` ships the hidden text to the browser and hides
 * it with CSS — a determined player with dev-tools could read it. Fine for
 * cosmetic layers. For content that a peek would spoil, use per-user ownership or
 * duplicate documents instead of ship-then-hide.
 */
(() => {
  const NS = "skill-aware-journals";
  const LOG = (...a) => console.log(`[SAJ]`, ...a);

  // Idempotent load guard — safe to eval this file repeatedly in one session.
  if (globalThis.__SAJ__?.installed) {
    LOG("already installed; refreshing handlers");
  }
  const SAJ = (globalThis.__SAJ__ = globalThis.__SAJ__ || {});
  // Convenience global so macros/console can call `SAJ.setPreview("unskilled")`.
  globalThis.SAJ = SAJ;

  // ---- Base functional CSS -------------------------------------------------
  // Only the mechanics live here. Cosmetic `.is-active` styling is best authored
  // inline on the element (per-document), but we ship a sensible default so the
  // effect is visible without any page CSS.
  // Container-agnostic on purpose: journal page-content container classes vary by
  // Foundry version, so we key off our own marker classes (collision risk inside a
  // journal page is negligible).
  //
  // Reveal hiding uses `:not(.saj-reveal-on)` + !important so that (a) reveals are
  // hidden before JS runs (no flash) and (b) when the JS adds `saj-reveal-on` for a
  // qualifying viewer, NO hiding rule matches and the element renders at its natural
  // display — tag-agnostic, and it beats any inline style. (Setting `style.display=""`
  // instead would just fall back to a stylesheet `display:none` and stay hidden.)
  const CSS = `
    /* reveal layers are hidden until the JS marks the viewer as qualifying */
    .skill-reveal:not(.saj-reveal-on) { display: none !important; }

    /* default "trained eye" restyle — a document can override inline.
       A "color" is NOT optional here: without it the span inherits the sheet's text
       colour, and on a dark journal theme that is near-white on pale yellow —
       the highlight reads as a redaction bar and the payoff text is invisible
       until the player drag-selects it. Always pin both halves of the pair. */
    .skill-style.is-active {
      font-family: "Courier New", monospace;
      background: #ffe9a8;
      color: #1a1a1a;
      padding: 0 2px;
      border-radius: 2px;
    }

    /* GM authoring aid: outline every skill-marked element so the GM can
       see the hidden structure at a glance */
    .gm-marked[data-skill] {
      outline: 1px dashed #c66;
      outline-offset: 1px;
    }
  `;

  function injectCSS() {
    let el = document.getElementById(`${NS}-css`);
    if (!el) {
      el = document.createElement("style");
      el.id = `${NS}-css`;
      document.head.appendChild(el);
    }
    el.textContent = CSS;
  }

  // ---- GM preview mode -----------------------------------------------------
  // The GM often needs to see what a player *without* the right skill sees,
  // without logging in as them. `gmPreview` controls what a GM's own view shows:
  //   "all"        -> GM sees everything (+ gm-marked outlines). Default.
  //   "unskilled"  -> GM sees as a player with NO qualifying skills (fallbacks
  //                   only) — "how did the players who missed this see it?"
  //   "character"  -> GM sees as their own assigned character's skills.
  // Stored in a client-scope setting when installed as a module; falls back to a
  // global when injected inline, so it works in both modes.
  const MODE_KEY = "gmPreview";
  const MODES = ["all", "unskilled", "character"];

  function getMode() {
    try {
      if (game.settings?.settings?.has(`${NS}.${MODE_KEY}`)) {
        return game.settings.get(NS, MODE_KEY);
      }
    } catch (_) {}
    return globalThis.__SAJ_GM_PREVIEW || "all";
  }

  function setMode(mode) {
    if (!MODES.includes(mode)) mode = "all";
    globalThis.__SAJ_GM_PREVIEW = mode;
    try {
      if (game.settings?.settings?.has(`${NS}.${MODE_KEY}`)) {
        game.settings.set(NS, MODE_KEY, mode); // fires onChange -> rerender
        return mode;
      }
    } catch (_) {}
    rerenderJournals(); // inline path: no setting, re-render ourselves
    return mode;
  }

  // Re-render any open journal sheets so a mode change takes effect immediately.
  function rerenderJournals() {
    for (const j of game.journal ?? []) {
      if (j.sheet?.rendered) j.sheet.render(false);
    }
  }

  // ---- Viewer resolution ---------------------------------------------------
  // Production: the logged-in User's assigned character + GM flag, with the GM
  // preview mode applied. Test-only override: globalThis.__SAJ_IMPERSONATE =
  // { actorId, asGM } to render the page "as" any viewer (used by test harnesses).
  function resolveViewer() {
    const imp = globalThis.__SAJ_IMPERSONATE;
    if (imp) {
      const actor = imp.actorId ? game.actors.get(imp.actorId) : null;
      return { actor, isGM: !!imp.asGM, impersonated: true };
    }

    const isGM = !!game.user?.isGM;
    const character = game.user?.character ?? null;

    if (isGM) {
      const mode = getMode();
      // In a preview mode the GM drops GM-sees-all and views as a player would
      // (no gm-marked outlines, real gating), so they can check the miss case.
      if (mode === "unskilled") return { actor: null, isGM: false, preview: mode };
      if (mode === "character") return { actor: character, isGM: false, preview: mode };
    }
    return { actor: character, isGM };
  }

  // ---- Skill rating resolver ----------------------------------------------
  // Selector grammar:
  //   "accounting"                -> system.skills.accounting.proficiency
  //   "lang:French"               -> typedSkills entry, group "Foreign Language", label "French"
  //   "typed:Science:Physics"     -> typedSkills entry, group "Science", label "Physics"
  // Returns a number (0 when absent / no actor).
  function ratingOf(selector, actor) {
    if (!actor || !selector) return 0;
    const sys = actor.system ?? {};

    // Typed-skill selectors.
    let group = null, label = null;
    if (selector.startsWith("lang:")) {
      group = "Foreign Language";
      label = selector.slice(5);
    } else if (selector.startsWith("typed:")) {
      const parts = selector.split(":");
      group = parts[1];
      label = parts.slice(2).join(":");
    }
    if (group != null) {
      const typed = sys.typedSkills ?? {};
      const norm = (s) => String(s ?? "").trim().toLowerCase();
      const entry = Object.values(typed).find(
        (e) => norm(e.group) === norm(group) && norm(e.label) === norm(label)
      );
      return Number(entry?.proficiency ?? 0);
    }

    // Standard skill.
    return Number(sys.skills?.[selector]?.proficiency ?? 0);
  }

  // ---- The transform -------------------------------------------------------
  // Given a root element, mutate every [data-skill] node for the current viewer.
  function transform(root) {
    if (!root || !root.querySelectorAll) return;
    const marked = root.querySelectorAll("[data-skill]");
    if (!marked.length) return;

    const { actor, isGM } = resolveViewer();

    marked.forEach((el) => {
      const min = Number(el.dataset.min ?? 1);
      const have = isGM || ratingOf(el.dataset.skill, actor) >= min;

      if (el.classList.contains("skill-reveal")) {
        // Add the class to un-hide (see CSS note); remove to re-hide on re-render.
        el.classList.toggle("saj-reveal-on", have);
      } else if (el.classList.contains("skill-hide")) {
        // Inline display:none always wins, so this is safe as a direct toggle.
        el.style.display = have ? "none" : "";
      } else if (el.classList.contains("skill-style")) {
        el.classList.toggle("is-active", have);
      }

      // GM sees everything AND gets the authoring outline. (GM already qualifies
      // via `have`, so reveals are shown by the branch above — nothing extra here.)
      el.classList.toggle("gm-marked", isGM);
    });
  }
  SAJ.transform = transform;
  SAJ.ratingOf = ratingOf;
  SAJ.resolveViewer = resolveViewer;
  SAJ.getMode = getMode;
  // GM preview API — usable from a macro or the console:
  //   SAJ.setPreview("unskilled")  // see what a no-skill player sees
  //   SAJ.setPreview("all")        // back to GM-sees-all
  //   SAJ.cyclePreview()           // all -> unskilled -> character -> all
  SAJ.setPreview = (mode) => {
    const m = setMode(mode);
    try { ui.notifications?.info(`Skill-Aware Journals — GM preview: ${m}`); } catch (_) {}
    return m;
  };
  SAJ.cyclePreview = () => SAJ.setPreview(MODES[(MODES.indexOf(getMode()) + 1) % MODES.length]);

  // Extract the root HTMLElement from a render hook's args, whether Foundry hands
  // us an ApplicationV2 element (HTMLElement) or a classic jQuery wrapper.
  function rootFromArg(arg) {
    if (!arg) return null;
    if (arg instanceof HTMLElement) return arg;
    if (arg.jquery || (arg[0] instanceof HTMLElement)) return arg[0];
    return null;
  }

  // ---- Hook registration ---------------------------------------------------
  // Confirmed on Foundry v14.364 (deltagreen): the per-page hook that fires with
  // the rendered text-page DOM is `renderJournalEntryPageSheet`. The others are
  // cross-version fallbacks (older/newer naming); registering on all of them is
  // safe because `transform` is idempotent and deterministic per viewer, so a
  // double-fire just recomputes the same result. `renderJournalEntrySheet` also
  // fires (whole-entry) and would re-scan the same nodes — harmless.
  const CANDIDATE_HOOKS = [
    "renderJournalEntryPageSheet", // ← confirmed v14.364
    "renderJournalTextPageSheet",  // fallback (other versions)
    "renderJournalPageSheet",      // fallback (other versions)
  ];

  // Remove any previously-registered handlers (idempotent re-eval).
  if (Array.isArray(SAJ._hookIds)) {
    for (const { name, id } of SAJ._hookIds) {
      try { Hooks.off(name, id); } catch (_) {}
    }
  }
  SAJ._hookIds = [];
  SAJ.firedHooks = SAJ.firedHooks || {};

  for (const name of CANDIDATE_HOOKS) {
    const id = Hooks.on(name, (...args) => {
      // Signature varies: (app, html[, data]) classic; (app, element, ctx, opts) V2.
      const root = rootFromArg(args[1]);
      if (!root) return;
      SAJ.firedHooks[name] = (SAJ.firedHooks[name] || 0) + 1;
      LOG(`hook fired: ${name}`);
      transform(root);
    });
    SAJ._hookIds.push({ name, id });
  }

  // ---- GM preview: setting + keybinding ------------------------------------
  // Registered at init when installed as a module. (Injected inline after `ready`,
  // these registrations are skipped — use SAJ.setPreview() instead.)
  function registerControls() {
    try {
      game.settings.register(NS, MODE_KEY, {
        name: "GM view of skill-aware journals",
        hint: "Everything (default), or preview what a player would see — an unskilled player (missed clues), or your own assigned character.",
        scope: "client",
        config: true,
        type: String,
        default: "all",
        choices: {
          all: "Everything (GM)",
          unskilled: "Preview: unskilled player",
          character: "Preview: my assigned character",
        },
        onChange: () => rerenderJournals(),
      });
    } catch (e) { LOG("settings.register skipped:", e?.message ?? e); }

    try {
      game.keybindings.register(NS, "cyclePreview", {
        name: "Cycle GM preview (all / unskilled / character)",
        editable: [{ key: "KeyJ", modifiers: ["Control", "Shift"] }],
        restricted: true, // GM only
        onDown: () => { SAJ.cyclePreview(); return true; },
      });
    } catch (e) { LOG("keybindings.register skipped:", e?.message ?? e); }
  }

  if (game?.ready) {
    // Inline path: init already fired. Settings/keybindings can't register now;
    // the global-backed SAJ.setPreview() still works.
    LOG("post-ready load — GM preview via SAJ.setPreview(); setting/keybinding need a module install");
  } else {
    Hooks.once("init", registerControls);
  }

  injectCSS();
  SAJ.installed = true;
  LOG(`installed — ${CANDIDATE_HOOKS.length} candidate hooks registered`);
})();

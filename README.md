# Skill-Aware Journals

A tiny [Foundry VTT](https://foundryvtt.com/) module that makes a journal page **react to the
viewing player's character skills**. One stored document renders differently for each viewer: mark a
span to be revealed, hidden, or restyled when the viewer's character meets a skill threshold — an
English translation, a highlighted anomaly, a note only a specialist would catch. The GM sees
everything, or can preview any viewpoint.

Originally built for the **Delta Green** (`deltagreen` system); the marker/authoring layer is
system-agnostic and only the skill resolver is system-specific (easy to port — see below).

---

## Install

In Foundry: **Setup → Add-on Modules → Install Module**, and paste this **Manifest URL** into the
box at the bottom:

```
https://github.com/willisterman/skill-aware-journals/releases/latest/download/module.json
```

Then enable it in your world's **Manage Modules**. It self-registers; there's nothing to configure.

## How it works

The module registers a journal-page **render hook**. On each render it reads *that viewer's* assigned
character (`game.user.character`) and GM flag, then walks the page for `[data-skill]` elements and
shows / hides / restyles each based on whether the viewer's skill rating meets the element's
threshold. Nothing is stored per-viewer — the transform is recomputed on every render. No skill
checks are rolled and no game system is patched; it only *reads* sheet values.

## Authoring

Add a class + `data-skill` (+ optional `data-min`) to any `<span>` / `<div>` in the page HTML:

| Class | When the viewer **qualifies** | Use for |
|---|---|---|
| `skill-reveal` | hidden by default → **shown** | occult words becoming legible; a hidden translated line |
| `skill-hide` | visible by default → **hidden** | the fallback the reveal replaces (the garbled / foreign version) |
| `skill-style` | always visible → gains `.is-active` (CSS restyles it) | figures/anomalies a trained eye catches |

`data-skill` selector grammar (deltagreen):

- `accounting`, `occult`, `forensics`, … — a standard skill key (`system.skills.<key>`)
- `lang:French` — a *Foreign Language* typed skill labelled *French*
- `typed:Science:Physics` — any typed skill by `group:label`

`data-min="<n>"` is the proficiency % threshold (omit → `1`, i.e. "has any rating").

> **Overriding `.is-active` styling:** do it in CSS you control (a small module or world stylesheet),
> not in the page HTML — Foundry strips `<style>` blocks from stored journal content, and an inline
> `style=` on the span applies whether or not the viewer qualifies, so it recolours the un-qualified
> rendering too. And whenever you set a `background`, set a `color` with it: a span that overrides
> only the background inherits the journal sheet's text colour, so an override that looks right on a
> light theme renders as an unreadable block on a dark one — the highlight your player earned reads
> to them as a redaction bar.

```html
<!-- language swap: pair a hide + a reveal on the same skill -->
<span class="skill-hide"   data-skill="lang:French">…le texte en français…</span>
<span class="skill-reveal" data-skill="lang:French">…the same text, in English…</span>

<!-- trained eye: always visible, restyled when qualified -->
An adjustment of <span class="skill-style" data-skill="accounting" data-min="30">$14,200</span> …

<!-- occult glimmer: hidden until qualified -->
<span class="skill-reveal" data-skill="occult" data-min="50">…the marks resolve: IT WAITS BELOW…</span>
```

Author the page as an **HTML text page** (not an image) — the effects need real text. Do **not** add
inline `display:none` to reveals; the module hides them via CSS and un-hides by toggling a class.

## GM preview — see what a player without the skill saw

By default the GM sees everything (plus a dashed outline on every marked element). To check the
*miss* case, switch the **GM view** mode:

- **Module Settings → "GM view of skill-aware journals":** *Everything (GM)* / *Preview: unskilled
  player* / *Preview: my assigned character*. (Client-scoped — only changes your own view.)
- **Keybinding:** `Ctrl+Shift+J` cycles the three modes.
- **Macro / console:** `SAJ.setPreview("unskilled")`, `SAJ.setPreview("all")`, `SAJ.cyclePreview()`.

Open journals re-render immediately and a notification confirms the active mode.

## Constraints

- **HTML pages only.** Inline reveal/restyle effects need the document to live as HTML text, not a
  rendered image. (An image prop can only be swapped whole — clean vs. annotated variant.)
- **Cosmetic secrecy.** `skill-reveal` ships the privileged text to the browser and hides it with
  CSS; a determined player with dev-tools could read it. Fine for flavour (translations, highlights,
  glimmers). For anything a peek would *spoil*, deliver the qualified variant only (per-user
  ownership / duplicate documents) or keep it a GM reveal — don't ship-then-hide.

## Porting to another game system

Only one function is system-specific: `ratingOf(selector, actor)` in `skill-aware-journals.js`. It
maps a `data-skill` selector to a number off `actor.system`. Rewrite that mapping for your system's
skill data model and the rest (markers, hook, GM preview) works unchanged.

## License

MIT — see [LICENSE](LICENSE).

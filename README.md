# ST-LPE-Dynamic-Memory

Standalone companion sub-extension for **Lapis Philosophorum Engine (LPE)**.

It adds a small **dynamic lorebook** for slower-moving background details: local lore,
rumors, news, side notes, and minor events. Entries stay resident while relevant, **fade
in salience over LPE turns** when unmentioned, and **resurface** when matching keywords,
locations, or entities appear again.

## Boundaries

- **LPE Core remains the source of truth** for canonical named cast, bonds, the health
  doll, spatial Atlas, `world.ct` turn state, swipe isolation, and
  `<lpe_tail>` / `<lpe_receipt>` / Clerk synchronization.
- This extension owns only its own dynamic lore entries, salience decay, reactivation,
  bounded prompt injection, settings, and companion UI.
- It reads LPE state only through `window.__lpeApi` when available and degrades cleanly
  when LPE is absent or disabled.
- It never clones or rewrites SillyTavern world-info books, never hides chat history,
  and never calls an auxiliary LLM provider.
- The active player persona (`{{user}}`) is excluded from generic lore/NPC trigger
  matching.

## How it works

- **Capture:** add a lore title, summary, optional keywords, tags, and a category
  (`lore`, `rumor`, `news`, `note`, `event`).
- **Fade:** each LPE turn advance decays salience for unpinned entries. Low-salience
  entries move from `active` to `dormant`; manual archives move to `archived`.
- **Resurface:** recent story text, player input, LPE location names, on-screen cast,
  off-screen agendas, entity state, and inventory terms are matched deterministically.
  Matches boost salience and reactivate dormant entries.
- **Bound:** at most `maxEntries` entries and `maxChars` characters are injected in a
  single `<lpe_dynamic_memory>` block. Pinned entries are prioritized. If nothing
  qualifies, no block is injected.
- **Rollback:** message checkpoints restore lore state after swipes, message edits,
  and deletions.
- **Isolation:** state is stored per chat/branch in `chat_metadata.lpe_dynamic_memory`.

## Setup

1. Place this folder under SillyTavern
   `public/scripts/extensions/third-party/ST-LPE-Dynamic-Memory/`.
2. Enable **LPE Dynamic Memory** in SillyTavern's Extensions settings.
3. Optionally install/enable LPE; without it, turn tracking falls back to assistant
   reply counts and contextual reactivation simply has no LPE scene terms.
4. Add background lore in the **LPE Dynamic Memory** panel.

## Controls

- Enable/disable the dynamic lorebook.
- Enable/disable bounded prompt injection.
- Tune decay per turn, maximum entries, maximum characters, and injection depth.
- Add lore entries with keywords and tags.
- Pin (always prioritize), archive (sleep until restored), restore, or delete entries.
- Inspect salience, hits, misses, last use, and decay rate per entry.

## UI

The settings panel uses scoped `.lpe-dm-*` classes and inherits LPE/SillyTavern
dark frosted tokens where available (`#1D1D20`, `#9AD6CF`, `#F1BE9A`), with `✦`
accents, `tabular-nums`, responsive layout, and `prefers-reduced-motion` support.

## License

This extension is licensed under **CC BY-NC 4.0**, matching the LPE repository license.
See the local `LICENSE` file for the full notice.

## Credits

Dynamic lorebook / fading-memory concepts inspired by
[`shrink1024/fish-memory`](https://github.com/shrink1024/fish-memory).

No upstream code, prompts, styles, or assets were copied. This is an independent
clean-room implementation; `fish-memory` currently grants no open-source license,
so only high-level behavioral concepts were referenced.

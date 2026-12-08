# Quiet Notes 0.2 implementation

Approved 2026-12-08. Source baseline is ../.review/quiet-notes-source; preserve it and ../quiet-notes-0.1.0. This directory is the isolated development copy of a non-Git project.

## Binding requirements

- One real editor context line and fixed reader region. Covered region shows a few real lines near the cursor. No source/title/reading hints on the ordinary surface. Sources/settings/help in an overflow menu. Real identity allowed in explicitly entered management flows.
- mouseInput area/icon/none (default area), always allow keyboard; textStyle plain/comment (default plain). Preserve hold/toggle, fontSize 12..20, lines 1..3, autoHideSeconds 2..30 default 8, original timer starts per reveal and is never extended by moving.
- Explicit open/click focuses the independent region. Buttons retain native Space. Keep focus during loading, never steal it when asynchronous loading finishes. Release/blur/pointer leaving Notes/editor switch/Esc/timeout erase text and invalidate late replies.
- Hidden navigation freezes location. One physical arrow key press per move. Wheel events form a burst until 150 ms of quiet, maximum one move per burst, no queued navigation.
- Automatic last-real-document restore stays covered, never opens interactive pickers/login or reopens a closed view. Same-session reopen reuses memory. Preserve old chapter/cursor on next chapter failure and allow retry. Loading success stays covered.
- Pure grapheme-based windows; navigation advances only after actual measured rendering acknowledgement. Acknowledgement bound to view instance, document generation, request and window. Covers/resize/source changes/dispose invalidate pending windows. Previous/reverse chapter paging cannot skip short lines.
- Migrate old location once; demo cannot overwrite real location. Clear removes old and new positions and prevents reimport. Credentials remain in SecretStorage. No text persisted, no editor files written, no code transmitted externally.
- Deliver 0.2.0 VSIX/source/standalone preview/docs/validation; verify type/core/UI and actual Windows VS Code focus independently.

## Ownership and sequence

1. Core/session plus meaningful regression tests — core implementer.
2. Shared webview, reader HTML/CSS, browser tests — UI implementer (same locked contracts).
3. Host VS Code integration, persistence, editor context, preview integration, packaging — root.
4. Independent whole-change review, repairs, final checks and delivery — root plus reviewer.

Independent core/UI files may be implemented concurrently using the contracts in src/contracts.ts. No agent may change another owner's files.

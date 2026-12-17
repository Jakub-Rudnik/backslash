# 7. File tabs, kept per device, and preferences, synced per user

- Status: accepted
- Date: 2026-12-17

## Context

ADR 0006 left file tabs out to keep the sidebar work small. Switching between a few files (main file, a chapter, the bibliography) through the tree or `Ctrl+P` is now the slow part of editing. VS Code-style tabs need a preview-tab option a user can turn off, and the app had nowhere to keep such a choice except separate `localStorage` keys.

## Decision

- **Tabs are private and per device.** Each member has their own tabs per project, kept in `localStorage`. Collaborators never see them. The URL hash still names the active tab.
- **Preview tabs, on by default.** Opening a file from the tree, Outline, Search, a compile error or SyncTeX replaces the one preview tab. The member's own edit, a double-click, dragging the tab or "Keep open" turns it into a regular tab. Others' edits don't.
- **Each tab keeps its editor state**: cursor, selection, scroll and undo history while it is open; cursor and scroll across reloads.
- **Preferences live on the server; layout stays on the device.** Theme, line wrap, preview tabs and dismissed hints are preferences, stored per user (`user.preferences`, validated in `packages/shared`) and cached locally so the first paint is right. Sidebar state, Code/PDF toggles and tabs depend on the screen, so they stay in `localStorage`.
- **No tab strip below `md`.** Opening a file on a phone still updates the preview tab, so tabs match when the screen gets wider.
- **Shortcuts** avoid keys the browser keeps (`Ctrl+W`, `Ctrl+T`, `Ctrl+Tab`): `Alt+W` closes, `Alt+[` / `Alt+]` move between tabs, and `Alt+1`…`Alt+9` jump to one.

## Alternatives

- **Tabs on the server**: they would follow the user to other devices, but tabs on a phone and a big monitor are not the same set, and every click would be a write.
- **Preferences in `localStorage`, as before**: no migration or endpoint, but each new device starts from defaults.
- **No preview tabs**: simpler, but every jump from Outline, an error or the PDF would add a tab.

## Consequences

- Existing `localStorage` preferences move to the server on first load, then the local keys are removed.
- One tab group only; splits would be a new decision.

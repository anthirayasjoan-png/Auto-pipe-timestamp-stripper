# Auto Pipe Timestamp Stripper

Obsidian plugin that instantly rewrites internal links to piped aliases, hiding Zettelkasten timestamp prefixes.

Type or pick `[[202610122345 Ben Ten]]` → becomes `[[202610122345 Ben Ten|Ben Ten]]` the moment the closing `]]` lands.

## Architectural blueprint

* **CM6 `EditorState.transactionFilter`** watches every user transaction. When the change closes a `[[...]]` (or `![[...]]`) span, the filter *appends* a follow-up transaction — tagged with a private `Annotation` — that rewrites the link. The filter early-exits on any transaction carrying that annotation, which is how loops are broken. Cursor is placed at the end of the rewrite by computing offsets on the pending change (no DOM reads, no `ViewPlugin.dispatch` inside `update`).
* **Regex engine** — `linkTransformer.ts` compiles user patterns once on settings save, applies them left-to-right against the link *basename*, returns `null` (→ no rewrite) if nothing changed or the result is empty. Invalid patterns are caught at compile time and surfaced red in the settings UI.
* **Undo suspension** — every auto-pipe records `{from, to, target}` in a short ring buffer. If the next transaction is a `userEvent("undo")` matching one of them, the target is added to a session-scoped `Set<string>` so subsequent inserts of the same link are passed through untouched.
* **Vault refactor** — command-palette actions `Convert links in active note` and `Convert links in vault` use `Vault.process` (atomic write, avoids editor conflicts) and chunk vault scans with `await setTimeout(0)` every 25 files to keep the UI responsive.

## Files

```
manifest.json
package.json
tsconfig.json
esbuild.config.mjs
styles.css
src/
  main.ts              — plugin class, commands, settings load/save
  settings.ts          — settings shape, defaults, SettingTab UI
  linkTransformer.ts   — pattern compile + strip (pure functions)
  editorExtension.ts   — CM6 transactionFilter + undo suspension
  vaultRefactor.ts     — active-note + whole-vault conversion
```

## Build

```
npm install --legacy-peer-deps
npm run build          # produces main.js next to manifest.json
```

Then copy (or symlink) the folder into your test vault's `.obsidian/plugins/` and enable it in Community Plugins.

## Settings

* **Strip patterns** (default: `^\d{12,14}\s+` and `^\d{4}-\d{2}-\d{2}[_\s]+`) — one regex per line.
* **Ignored folder prefixes** — one prefix per line (e.g. `Templates/`).
* **Transform image / file embeds** — also rewrites `![[...]]`.
* **Skip inside code blocks and frontmatter** — recommended on.

## Manual test checklist

1. Autocomplete-pick `202610122345 Ben Ten` → becomes `[[202610122345 Ben Ten|Ben Ten]]`.
2. Hand-type `[[202601011200 Foo]]` → same rewrite on typing `]]`.
3. `Ctrl+Z` immediately after → reverts, then re-typing the same target is **not** re-piped.
4. Ignored-prefix target (e.g. `Templates/foo`) → left alone.
5. Inside a fenced code block → left alone.
6. `![[202601011200 diagram.png]]` → becomes `![[202601011200 diagram.png|diagram]]` (toggle off → left alone).
7. Run **Convert links in active note** on a file full of legacy `[[timestamp title]]` links → all pipe on one atomic save.

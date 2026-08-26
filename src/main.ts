import { Editor, Menu, Notice, Plugin } from "obsidian";
import {
  AutoPipeSettingTab,
  DEFAULT_SETTINGS,
  PluginSettings,
} from "./settings";
import {
  BuildOptions,
  compilePatterns,
  computeAlias,
  findLinkAt,
  splitPiped,
} from "./linkTransformer";
import {
  SharedRuntimeState,
  buildEditorExtension,
  createRuntimeState,
} from "./editorExtension";
import { convertActiveNote, convertVault } from "./vaultRefactor";

const LINE_LINK_RE = /(!?)\[\[([^\[\]\n]+?)\]\]/g;
const SUGGESTER_SELECTOR = ".suggestion-container";

// Auto-strip fires only when the change was caused by one of these
// interactions. Tab, Space, plain typing, and paste are ignored.
const ACCEPT_WINDOW_MS = 250;

export default class AutoPipePlugin extends Plugin {
  settings!: PluginSettings;
  private compiledPatterns: RegExp[] = [];
  private compiledIgnoredFilenames: RegExp[] = [];
  private runtime: SharedRuntimeState = createRuntimeState();
  private fallbackTimer: number | null = null;

  /**
   * Timestamp (ms) of the most recent Enter keydown, mouse click on a
   * suggestion, or invocation of the "Accept highlighted suggestion" command.
   * Auto-strip fires only when editor-change happens within ACCEPT_WINDOW_MS
   * of this. Tab, Space, plain letters, and other mouse targets leave it stale.
   */
  private lastAcceptAt = 0;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.recompile();

    // Passive CM6 extension — tracks undos of our recent auto-strips.
    this.registerEditorExtension(buildEditorExtension(this.runtime));

    // ---- Passive accept detector ----
    //
    // These handlers only READ the event to timestamp the accept. They never
    // call preventDefault or stopPropagation — Obsidian's picker still handles
    // the key or click completely on its own.
    //
    // The Enter listener uses CAPTURE phase so it fires BEFORE CodeMirror's
    // internal keymap (which processes suggester acceptance and may not let
    // the event bubble back up to a plain document-level listener).
    this.registerDomEvent(
      activeDocument,
      "keydown",
      (evt: KeyboardEvent) => {
        if (evt.key === "Enter") this.lastAcceptAt = Date.now();
      },
      { capture: true },
    );
    this.registerDomEvent(activeDocument, "mousedown", (evt: MouseEvent) => {
      const t = evt.target;
      if (t instanceof HTMLElement && t.closest(".suggestion-item")) {
        this.lastAcceptAt = Date.now();
      }
    });

    // ---- Auto-strip on editor change, gated by accept window ----
    this.registerEvent(
      this.app.workspace.on("editor-change", (editor) => {
        if (!this.settings.autoStripEnabled) return;
        if (Date.now() - this.lastAcceptAt > ACCEPT_WINDOW_MS) return;
        this.scheduleAutoStrip(editor);
      }),
    );

    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor) => {
        this.buildLinkContextMenu(menu, editor);
      }),
    );

    // ---- Commands ----
    this.addCommand({
      id: "accept-highlighted-suggestion",
      name: "Accept highlighted suggestion (and auto-strip)",
      checkCallback: (checking) => {
        const popup = this.findVisibleSuggester();
        if (!popup) return false;
        const selected = this.findSelectedSuggestion(popup);
        if (!selected) return false;
        if (checking) return true;
        // Mark the accept BEFORE clicking so the subsequent editor-change
        // sees a fresh lastAcceptAt and runs the auto-strip.
        this.lastAcceptAt = Date.now();
        selected.click();
        return true;
      },
    });

    this.addCommand({
      id: "pipe-link-at-cursor",
      name: "Pipe link at cursor",
      editorCallback: (editor) => this.pipeAtCursor(editor),
    });

    this.addCommand({
      id: "unpipe-link-at-cursor",
      name: "Unpipe link at cursor",
      editorCallback: (editor) => this.unpipeAtCursor(editor),
    });

    this.addCommand({
      id: "toggle-auto-strip",
      name: "Toggle auto-strip",
      callback: async () => {
        this.settings.autoStripEnabled = !this.settings.autoStripEnabled;
        await this.saveSettings();
        new Notice(
          `Auto pipe: auto-strip ${this.settings.autoStripEnabled ? "on" : "off"}.`,
        );
      },
    });

    this.addCommand({
      id: "convert-active-note",
      name: "Convert links in active note",
      callback: () => this.runConvertActiveNote(),
    });

    this.addCommand({
      id: "convert-vault",
      name: "Convert links in vault",
      callback: () => this.runConvertVault(),
    });

    this.addRibbonIcon("link", "Auto pipe: convert links in vault", () => {
      this.runConvertVault();
    });

    this.addSettingTab(new AutoPipeSettingTab(this.app, this));
  }

  onunload(): void {
    if (this.fallbackTimer !== null) {
      window.clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.recompile();
  }

  private recompile(): void {
    this.compiledPatterns = compilePatterns(
      this.settings.stripPatterns.split(/\r?\n/),
    ).patterns;
    this.compiledIgnoredFilenames = compilePatterns(
      this.settings.ignoredFilenamePatterns.split(/\r?\n/),
    ).patterns;
  }

  private buildOpts(): BuildOptions {
    return {
      patterns: this.compiledPatterns,
      ignoredPrefixes: this.splitLines(this.settings.ignoredFolders),
      allowedPrefixes: this.splitLines(this.settings.allowedFolders),
      ignoredFilenameRegexes: this.compiledIgnoredFilenames,
      minAliasLength: this.settings.minAliasLength,
      aliasPostProcess: {
        trimPunctuation: this.settings.aliasTrimPunctuation,
        underscoresToSpaces: this.settings.aliasUnderscoresToSpaces,
        titleCase: this.settings.aliasTitleCase,
      },
    };
  }

  private splitLines(raw: string): string[] {
    return raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  }

  runConvertActiveNote(): void {
    void convertActiveNote(
      this.app,
      this.buildOpts(),
      this.settings.transformEmbeds,
    );
  }

  runConvertVault(): void {
    void convertVault(
      this.app,
      this.buildOpts(),
      this.settings.transformEmbeds,
    );
  }

  // ---- Suggester lookups ----

  private findVisibleSuggester(): HTMLElement | null {
    const candidates =
      activeDocument.querySelectorAll<HTMLElement>(SUGGESTER_SELECTOR);
    for (const el of Array.from(candidates)) {
      if (el.offsetParent === null) continue;
      if (
        el.querySelector(".suggestion-item") ||
        el.querySelector(".suggestion") ||
        el.querySelector(".is-selected") ||
        el.querySelector(".mod-active")
      ) {
        return el;
      }
    }
    return null;
  }

  private findSelectedSuggestion(popup: HTMLElement): HTMLElement | null {
    return (
      popup.querySelector<HTMLElement>(".suggestion-item.is-selected") ??
      popup.querySelector<HTMLElement>(".suggestion-item.mod-active") ??
      popup.querySelector<HTMLElement>(".is-selected") ??
      popup.querySelector<HTMLElement>(".mod-active") ??
      popup.querySelector<HTMLElement>(".suggestion-item")
    );
  }

  // ---- Auto-strip after editor change ----

  private scheduleAutoStrip(editor: Editor): void {
    if (this.fallbackTimer !== null) window.clearTimeout(this.fallbackTimer);
    const delay = this.settings.debounceMs;
    this.fallbackTimer = window.setTimeout(() => {
      this.fallbackTimer = null;
      try {
        this.runAutoStripOnLine(editor);
      } catch (e) {
        console.error("[auto-pipe] auto-strip error", e);
      }
    }, delay);
  }

  private runAutoStripOnLine(editor: Editor): void {
    const cursor = editor.getCursor();
    const line = editor.getLine(cursor.line);
    const opts = this.buildOpts();
    const transformEmbeds = this.settings.transformEmbeds;
    const rewriteAlreadyPiped = this.settings.rewriteAlreadyPiped;

    LINE_LINK_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    const replacements: {
      from: number;
      to: number;
      text: string;
      target: string;
    }[] = [];

    while ((m = LINE_LINK_RE.exec(line)) !== null) {
      const bang = m[1];
      const inner = m[2];
      const pipeIdx = inner.indexOf("|");
      let target: string;
      if (pipeIdx === -1) {
        target = inner;
      } else if (rewriteAlreadyPiped) {
        target = inner.slice(0, pipeIdx);
        const existingAlias = inner.slice(pipeIdx + 1);
        const rawBasename = target
          .split("/")
          .pop()!
          .replace(/\.[^.]+$/, "");
        if (existingAlias !== target && existingAlias !== rawBasename) continue;
      } else {
        continue;
      }
      if (bang && !transformEmbeds) continue;
      if (this.runtime.suspendedTargets.has(target)) continue;
      const alias = computeAlias(target, opts);
      if (alias === null) continue;
      const newText = `${bang}[[${target}|${alias}]]`;
      if (newText === m[0]) continue;
      replacements.push({
        from: m.index,
        to: m.index + m[0].length,
        text: newText,
        target,
      });
    }

    if (replacements.length === 0) return;

    const lineStartOffset = this.absoluteOffsetOfLineStart(editor, cursor.line);
    for (let i = replacements.length - 1; i >= 0; i--) {
      const r = replacements[i];
      editor.replaceRange(
        r.text,
        { line: cursor.line, ch: r.from },
        { line: cursor.line, ch: r.to },
      );
      this.runtime.recentRewrites.push({
        from: lineStartOffset + r.from,
        to: lineStartOffset + r.from + r.text.length,
        target: r.target,
      });
    }
    while (this.runtime.recentRewrites.length > 16) {
      this.runtime.recentRewrites.shift();
    }
  }

  private absoluteOffsetOfLineStart(editor: Editor, line: number): number {
    let off = 0;
    for (let i = 0; i < line; i++) off += editor.getLine(i).length + 1;
    return off;
  }

  // ---- Manual pipe / unpipe at cursor ----

  private pipeAtCursor(editor: Editor): void {
    const cursor = editor.getCursor();
    const line = editor.getLine(cursor.line);
    const link = findLinkAt(line, cursor.ch);
    if (!link) {
      new Notice("Auto pipe: no link under cursor.");
      return;
    }
    const { target, alias: existingAlias } = splitPiped(link.inner);
    if (existingAlias !== null) {
      new Notice("Auto pipe: link is already piped.");
      return;
    }
    // Manual pipe on a single link — bypass folder / filename filters.
    const alias = computeAlias(target, {
      patterns: this.compiledPatterns,
      ignoredPrefixes: [],
      aliasPostProcess: {
        trimPunctuation: this.settings.aliasTrimPunctuation,
        underscoresToSpaces: this.settings.aliasUnderscoresToSpaces,
        titleCase: this.settings.aliasTitleCase,
      },
    });
    if (alias === null) {
      new Notice("Auto pipe: no strip pattern matches this link.");
      return;
    }
    editor.replaceRange(
      `${link.bang}[[${target}|${alias}]]`,
      { line: cursor.line, ch: link.from },
      { line: cursor.line, ch: link.to },
    );
  }

  private unpipeAtCursor(editor: Editor): void {
    const cursor = editor.getCursor();
    const line = editor.getLine(cursor.line);
    const link = findLinkAt(line, cursor.ch);
    if (!link) {
      new Notice("Auto pipe: no link under cursor.");
      return;
    }
    const { target, alias } = splitPiped(link.inner);
    if (alias === null) {
      new Notice("Auto pipe: link has no alias to strip.");
      return;
    }
    editor.replaceRange(
      `${link.bang}[[${target}]]`,
      { line: cursor.line, ch: link.from },
      { line: cursor.line, ch: link.to },
    );
  }

  // ---- Right-click menu ----

  private buildLinkContextMenu(menu: Menu, editor: Editor): void {
    const cursor = editor.getCursor();
    const line = editor.getLine(cursor.line);
    const link = findLinkAt(line, cursor.ch);
    if (!link) return;
    const { alias } = splitPiped(link.inner);
    if (alias === null) {
      menu.addItem((item) =>
        item
          .setTitle("Auto pipe: pipe this link")
          .setIcon("link")
          .onClick(() => this.pipeAtCursor(editor)),
      );
    } else {
      menu.addItem((item) =>
        item
          .setTitle("Auto pipe: unpipe this link")
          .setIcon("unlink")
          .onClick(() => this.unpipeAtCursor(editor)),
      );
    }
  }
}

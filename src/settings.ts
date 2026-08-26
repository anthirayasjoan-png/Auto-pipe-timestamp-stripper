import { App, PluginSettingTab, Setting } from "obsidian";
import type AutoPipePlugin from "./main";
import { compilePatterns } from "./linkTransformer";

export interface PluginSettings {
  autoStripEnabled: boolean;

  stripPatterns: string;
  ignoredFolders: string;
  allowedFolders: string;
  ignoredFilenamePatterns: string;
  minAliasLength: number;

  transformEmbeds: boolean;
  rewriteAlreadyPiped: boolean;

  debounceMs: number;

  aliasTrimPunctuation: boolean;
  aliasUnderscoresToSpaces: boolean;
  aliasTitleCase: boolean;
}

export const DEFAULT_SETTINGS: PluginSettings = {
  autoStripEnabled: true,

  stripPatterns: ["^\\d{12,14}\\s+", "^\\d{4}-\\d{2}-\\d{2}[_\\s]+"].join("\n"),
  ignoredFolders: "",
  allowedFolders: "",
  ignoredFilenamePatterns: "",
  minAliasLength: 1,

  transformEmbeds: true,
  rewriteAlreadyPiped: true,

  debounceMs: 60,

  aliasTrimPunctuation: false,
  aliasUnderscoresToSpaces: false,
  aliasTitleCase: false,
};

export class AutoPipeSettingTab extends PluginSettingTab {
  private plugin: AutoPipePlugin;

  constructor(app: App, plugin: AutoPipePlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    // Info banner
    const info = containerEl.createDiv({ cls: "setting-item-description" });
    info.createEl("p", {
      text: "When it fires: after you accept a link from Obsidian's picker with (a) Enter, (b) mouse click on a suggestion, or (c) a hotkey you bind to 'Auto pipe: accept highlighted suggestion'. Tab, Space, plain typing, and paste never trigger auto-strip. The plugin never blocks any keys — Obsidian's picker keeps full control.",
    });
    info.createEl("p", {
      text: "If Enter alone doesn't fire the strip on your Obsidian version, bind a hotkey (Ctrl+M / F2 / whatever you prefer) to the accept command below — that path always works.",
      cls: "aps-hint-muted",
    });

    // ---- Master ----
    new Setting(containerEl).setName("Auto-strip").setHeading();

    new Setting(containerEl)
      .setName("Enable auto-strip")
      .setDesc(
        "When on, the plugin pipes a newly inserted link whose target matches a strip pattern — but only if the link was accepted via Enter or mouse click. Manual commands and the right-click menu work either way.",
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.autoStripEnabled)
          .onChange(async (v) => {
            this.plugin.settings.autoStripEnabled = v;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Debounce (ms)")
      .setDesc(
        "Delay after link insertion before the auto-strip runs. 10 - 500. Default 60.",
      )
      .addText((t) =>
        t
          .setPlaceholder("60")
          .setValue(String(this.plugin.settings.debounceMs))
          .onChange(async (v) => {
            const n = Math.min(500, Math.max(10, parseInt(v, 10) || 60));
            this.plugin.settings.debounceMs = n;
            await this.plugin.saveSettings();
          }),
      );

    // ---- Patterns ----
    new Setting(containerEl).setName("Patterns").setHeading();

    new Setting(containerEl)
      .setName("Strip patterns")
      .setDesc(
        "One JavaScript regular expression per line. Applied left to right against the link basename to produce the alias.",
      );

    const patternsWrap = containerEl.createDiv();
    const patternsArea = patternsWrap.createEl("textarea", {
      cls: "aps-textarea",
    });
    patternsArea.value = this.plugin.settings.stripPatterns;
    const patternsError = patternsWrap.createDiv({ cls: "aps-regex-error" });
    const showErrors = (raw: string) => {
      const { errors } = compilePatterns(raw.split(/\r?\n/));
      patternsError.setText(
        errors.length === 0
          ? ""
          : errors
              .map((e) => `Line ${e.line}: /${e.source}/ — ${e.message}`)
              .join("\n"),
      );
    };
    showErrors(patternsArea.value);
    patternsArea.addEventListener("input", async () => {
      showErrors(patternsArea.value);
      this.plugin.settings.stripPatterns = patternsArea.value;
      await this.plugin.saveSettings();
    });

    // ---- Scope ----
    new Setting(containerEl).setName("Scope").setHeading();
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "These filters apply to auto-strip and to the batch conversion commands. The right-click manual pipe ignores them (explicit user action always wins).",
    });

    new Setting(containerEl)
      .setName("Ignored folder prefixes")
      .setDesc(
        "One path prefix per line (e.g. Templates/). Links whose target starts with one of these are skipped.",
      );
    const ignoredArea = containerEl.createEl("textarea", {
      cls: "aps-textarea",
    });
    ignoredArea.value = this.plugin.settings.ignoredFolders;
    ignoredArea.addEventListener("input", async () => {
      this.plugin.settings.ignoredFolders = ignoredArea.value;
      await this.plugin.saveSettings();
    });

    new Setting(containerEl)
      .setName("Allowlist folder prefixes")
      .setDesc(
        "When non-empty, only links whose target starts with one of these prefixes are stripped. One per line. Leave blank to strip everywhere.",
      );
    const allowedArea = containerEl.createEl("textarea", {
      cls: "aps-textarea",
    });
    allowedArea.value = this.plugin.settings.allowedFolders;
    allowedArea.addEventListener("input", async () => {
      this.plugin.settings.allowedFolders = allowedArea.value;
      await this.plugin.saveSettings();
    });

    new Setting(containerEl)
      .setName("Ignored filename patterns")
      .setDesc(
        "One regex per line, matched against the target basename (without extension). Useful for daily notes: ^\\d{4}-\\d{2}-\\d{2}$",
      );
    const ignoredNamesWrap = containerEl.createDiv();
    const ignoredNamesArea = ignoredNamesWrap.createEl("textarea", {
      cls: "aps-textarea",
    });
    ignoredNamesArea.value = this.plugin.settings.ignoredFilenamePatterns;
    const ignoredNamesError = ignoredNamesWrap.createDiv({
      cls: "aps-regex-error",
    });
    const showIgnoredErrors = (raw: string) => {
      const { errors } = compilePatterns(raw.split(/\r?\n/));
      ignoredNamesError.setText(
        errors.length === 0
          ? ""
          : errors
              .map((e) => `Line ${e.line}: /${e.source}/ — ${e.message}`)
              .join("\n"),
      );
    };
    showIgnoredErrors(ignoredNamesArea.value);
    ignoredNamesArea.addEventListener("input", async () => {
      showIgnoredErrors(ignoredNamesArea.value);
      this.plugin.settings.ignoredFilenamePatterns = ignoredNamesArea.value;
      await this.plugin.saveSettings();
    });

    new Setting(containerEl)
      .setName("Minimum alias length")
      .setDesc(
        "Skip strip if the stripped alias would be shorter than this many characters.",
      )
      .addText((t) =>
        t
          .setPlaceholder("1")
          .setValue(String(this.plugin.settings.minAliasLength))
          .onChange(async (v) => {
            const n = Math.max(1, parseInt(v, 10) || 1);
            this.plugin.settings.minAliasLength = n;
            await this.plugin.saveSettings();
          }),
      );

    // ---- Behavior ----
    new Setting(containerEl).setName("Behavior").setHeading();

    new Setting(containerEl)
      .setName("Transform image / file embeds")
      .setDesc("Also strip ![[...]] embeds.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.transformEmbeds).onChange(async (v) => {
          this.plugin.settings.transformEmbeds = v;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Re-strip already-piped links")
      .setDesc(
        "When Obsidian inserts [[folder/202... Name|202... Name]] with the raw filename as alias, re-strip that alias.",
      )
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.rewriteAlreadyPiped)
          .onChange(async (v) => {
            this.plugin.settings.rewriteAlreadyPiped = v;
            await this.plugin.saveSettings();
          }),
      );

    // ---- Alias polish ----
    new Setting(containerEl).setName("Alias polish").setHeading();
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "Applied after strip patterns run. All off by default — turn on only if your filenames need extra cleanup.",
    });

    new Setting(containerEl)
      .setName("Trim leading / trailing punctuation")
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.aliasTrimPunctuation)
          .onChange(async (v) => {
            this.plugin.settings.aliasTrimPunctuation = v;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Underscores and hyphens → spaces")
      .addToggle((t) =>
        t
          .setValue(this.plugin.settings.aliasUnderscoresToSpaces)
          .onChange(async (v) => {
            this.plugin.settings.aliasUnderscoresToSpaces = v;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl).setName("Title case").addToggle((t) =>
      t.setValue(this.plugin.settings.aliasTitleCase).onChange(async (v) => {
        this.plugin.settings.aliasTitleCase = v;
        await this.plugin.saveSettings();
      }),
    );

    // ---- Commands ----
    new Setting(containerEl).setName("All commands").setHeading();
    const hint = containerEl.createDiv({ cls: "setting-item-description" });
    hint.createEl("p", {
      text: "Bind hotkeys in Settings → Hotkeys, then search for these:",
    });
    const ul = hint.createEl("ul");
    ul.createEl("li", {
      text: "Auto pipe: accept highlighted suggestion (and auto-strip) — bind this to your favourite hotkey",
    });
    ul.createEl("li", { text: "Auto pipe: pipe link at cursor" });
    ul.createEl("li", { text: "Auto pipe: unpipe link at cursor" });
    ul.createEl("li", { text: "Auto pipe: toggle auto-strip" });
    ul.createEl("li", { text: "Auto pipe: convert links in active note" });
    ul.createEl("li", { text: "Auto pipe: convert links in vault" });

    // ---- Batch buttons ----
    new Setting(containerEl).setName("Batch conversion").setHeading();
    new Setting(containerEl)
      .setName("Convert existing unpiped links")
      .addButton((b) =>
        b
          .setButtonText("Active note")
          .onClick(() => this.plugin.runConvertActiveNote()),
      )
      .addButton((b) =>
        b
          .setButtonText("Entire vault")
          .setWarning()
          .onClick(() => this.plugin.runConvertVault()),
      );
  }
}

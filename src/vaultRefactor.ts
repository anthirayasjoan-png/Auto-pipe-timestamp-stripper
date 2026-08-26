import { App, Notice, TFile } from "obsidian";
import { rewriteText, BuildOptions } from "./linkTransformer";

const CHUNK = 25;

export async function convertActiveNote(
  app: App,
  opts: BuildOptions,
  transformEmbeds: boolean,
): Promise<void> {
  const file = app.workspace.getActiveFile();
  if (!file || file.extension !== "md") {
    new Notice("Auto Pipe: no active markdown note.");
    return;
  }
  const count = await processFile(app, file, opts, transformEmbeds);
  new Notice(`Auto Pipe: converted ${count} link${count === 1 ? "" : "s"} in ${file.basename}.`);
}

export async function convertVault(
  app: App,
  opts: BuildOptions,
  transformEmbeds: boolean,
): Promise<void> {
  const files = app.vault.getMarkdownFiles();
  const total = files.length;
  const notice = new Notice(`Auto Pipe: scanning 0 / ${total}…`, 0);
  let filesTouched = 0;
  let linksTouched = 0;

  try {
    for (let i = 0; i < total; i++) {
      const file = files[i];
      const count = await processFile(app, file, opts, transformEmbeds);
      if (count > 0) {
        filesTouched++;
        linksTouched += count;
      }
      if ((i + 1) % CHUNK === 0 || i === total - 1) {
        notice.setMessage(
          `Auto Pipe: ${i + 1} / ${total} scanned, ${linksTouched} link${linksTouched === 1 ? "" : "s"} converted`,
        );
        await yieldToUi();
      }
    }
  } finally {
    notice.hide();
  }
  new Notice(
    `Auto Pipe: done — ${linksTouched} link${linksTouched === 1 ? "" : "s"} across ${filesTouched} file${filesTouched === 1 ? "" : "s"}.`,
  );
}

async function processFile(
  app: App,
  file: TFile,
  opts: BuildOptions,
  transformEmbeds: boolean,
): Promise<number> {
  let converted = 0;
  await app.vault.process(file, (data) => {
    const { text, count } = rewriteText(data, opts, transformEmbeds);
    converted = count;
    return count > 0 ? text : data;
  });
  return converted;
}

function yieldToUi(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

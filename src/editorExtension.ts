import { EditorState, Extension, Transaction } from "@codemirror/state";

/**
 * Shared state between the passive undo-watcher (CM6 filter) and the
 * fallback rewriter (workspace `editor-change` handler).
 */
export interface SharedRuntimeState {
  /** targets to skip in future scans this session (undo suspension) */
  suspendedTargets: Set<string>;
  /** ring buffer of recent rewrites: from/to are positions in the doc AFTER the rewrite */
  recentRewrites: { from: number; to: number; target: string }[];
}

export function createRuntimeState(): SharedRuntimeState {
  return { suspendedTargets: new Set(), recentRewrites: [] };
}

/**
 * Passive CM6 extension. Never mutates transactions. Its only job is to watch
 * for undo events on positions we just auto-piped, and add those targets to a
 * session-scoped suspension set so the next auto-strip doesn't re-pipe them.
 *
 * The rewrite itself happens outside CM6 (via editor.replaceRange in main.ts),
 * so this extension is safe to compose alongside other plugins that filter
 * transactions.
 */
export function buildEditorExtension(state: SharedRuntimeState): Extension {
  const watcher = EditorState.transactionFilter.of((tr: Transaction) => {
    if (!tr.docChanged) return tr;
    if (!tr.isUserEvent("undo")) return tr;
    if (state.recentRewrites.length === 0) return tr;
    tr.changes.iterChanges((fromA, toA) => {
      for (let i = state.recentRewrites.length - 1; i >= 0; i--) {
        const rec = state.recentRewrites[i];
        if (rec.from === fromA && rec.to === toA) {
          state.suspendedTargets.add(rec.target);
          state.recentRewrites.splice(i, 1);
        }
      }
    });
    return tr;
  });
  return [watcher];
}

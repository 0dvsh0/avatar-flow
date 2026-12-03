import type { AppPanelProps, FsmSnapshot } from "@avatar-flow/core";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { loadMonaco, MONACO_EDITOR_OPTIONS } from "./monacoConfig.js";
import {
  CODING_STATE_ID,
  workspaceStore,
  type RunnerHandle,
  type WorkspaceSnapshot,
  type WorkspaceStore,
} from "./store.js";
import { countDiagnostics, createDebounce, SYNTAX_CHECK_DEBOUNCE_MS, type MonacoDiagnosticsApi } from "./syntaxCheck.js";
import { createStripTypes, createWorkerChannel, SandboxClient, type TypeScriptApi } from "./testRunner.js";
import "./InterviewWorkspace.css";

type Monaco = typeof import("monaco-editor");
type StandaloneEditor = import("monaco-editor").editor.IStandaloneCodeEditor;

export function useWorkspaceSnapshot(store: WorkspaceStore): WorkspaceSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/** Formats remaining milliseconds as m:ss. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** Creates the sandbox client and type stripper on first use (Web Worker, no GPU API). */
function createRunnerFactory(): () => Promise<RunnerHandle> {
  let cached: Promise<RunnerHandle> | undefined;
  return () => {
    cached ??= (async () => {
      const ts = (await import("typescript")) as unknown as TypeScriptApi;
      const client = new SandboxClient(() =>
        createWorkerChannel(new Worker(new URL("./sandbox.worker.ts", import.meta.url), { type: "module" })),
      );
      return { client, stripTypes: createStripTypes(ts) };
    })();
    return cached;
  };
}

/** Monaco-backed Code_Editor bound to the store. Monaco is loaded lazily (Req 1.9, 10.2). */
function CodeEditor({ store, snapshot }: { store: WorkspaceStore; snapshot: WorkspaceSnapshot }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<StandaloneEditor | null>(null);
  const monacoRef = useRef<Monaco | null>(null);
  const decorationsRef = useRef<string[]>([]);
  const lastRevisionRef = useRef(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const task = snapshot.task;
  const fileId = task?.starterFile.fileId;
  const text = fileId !== undefined ? snapshot.code[fileId] : undefined;

  // Create the editor once.
  useEffect(() => {
    let disposed = false;
    let cleanup: (() => void) | undefined;
    void loadMonaco<Monaco>()
      .then((monaco) => {
        if (disposed || !hostRef.current) return;
        monacoRef.current = monaco;
        const editor = monaco.editor.create(hostRef.current, {
          ...(MONACO_EDITOR_OPTIONS as object),
          value: "",
          language: "typescript",
          theme: "vs-dark",
        });
        editorRef.current = editor;
        const check = createDebounce(() => {
          const model = editor.getModel();
          if (!model) return;
          void countDiagnostics(monaco as unknown as MonacoDiagnosticsApi, model)
            .then((n) => store.setDiagnosticCount(n))
            .catch(() => undefined);
        }, SYNTAX_CHECK_DEBOUNCE_MS);
        const sub = editor.onDidChangeModelContent(() => {
          const id = store.getSnapshot().task?.starterFile.fileId;
          if (id !== undefined) store.setCode(id, editor.getValue());
          check();
        });
        cleanup = () => {
          check.cancel();
          sub.dispose();
          editor.dispose();
        };
      })
      .catch(() => setLoadFailed(true));
    return () => {
      disposed = true;
      cleanup?.();
      editorRef.current = null;
    };
  }, [store]);

  // Sync store text, mutations and highlights into the editor.
  useEffect(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    const model = editor?.getModel();
    if (!editor || !monaco || !model) return;
    if (task) monaco.editor.setModelLanguage(model, task.codeLanguage);
    const m = snapshot.mutation;
    if (m && m.revision !== lastRevisionRef.current) {
      lastRevisionRef.current = m.revision;
      // One undoable operation: undo stops only around the whole edit list.
      editor.pushUndoStop();
      for (const e of m.edits) {
        editor.executeEdits(
          "mutate-code",
          [{ range: new monaco.Range(e.start_line, e.start_column, e.end_line, e.end_column), text: e.text }],
        );
      }
      editor.pushUndoStop();
    }
    if (text !== undefined && model.getValue() !== text) model.setValue(text);
    decorationsRef.current = editor.deltaDecorations(
      decorationsRef.current,
      snapshot.highlights.flatMap((h) =>
        h.ranges.map((r) => ({
          range: new monaco.Range(r.startLine, 1, r.endLine, 1),
          options: { isWholeLine: true, className: "iw-highlight" },
        })),
      ),
    );
  }, [text, task, snapshot.mutation, snapshot.highlights]);

  if (loadFailed) {
    return (
      <pre className="iw-editor-fallback" aria-label="Code (read-only fallback)">
        {text ?? ""}
      </pre>
    );
  }
  return <div ref={hostRef} className="iw-editor" aria-label="Code editor" />;
}

/**
 * Interview_Workspace panel. Rendered by the Client_Shell inside its workspace region, in normal flow with
 * no fixed or absolute positioning, so it never covers the avatar video, Connection_State or Rubric_HUD
 * (Req 10.12). Controls are shown in every stage; Run Tests is enabled only in LIVE_CODING_SABOTAGE (Req 10.11).
 */
export function Workspace(props: AppPanelProps<FsmSnapshot | null, unknown>) {
  const store = workspaceStore;
  const snapshot = useWorkspaceSnapshot(store);
  const stateId = props.snapshot?.state_id ?? null;
  const [, tick] = useState(0);

  useEffect(() => {
    store.bindSend(props.send);
    store.setRunnerFactory(createRunnerFactory());
    return () => {
      store.bindSend(null);
      store.setRunnerFactory(null);
    };
  }, [store, props.send]);

  useEffect(() => {
    store.syncState(stateId);
  }, [store, stateId]);

  const hasCountdown = snapshot.fixCountdown !== null;
  useEffect(() => {
    if (!hasCountdown) return;
    const h = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(h);
  }, [hasCountdown]);

  const onRun = useCallback(() => void store.runTests(), [store]);

  const remainingMs = snapshot.fixCountdown ? Math.max(0, snapshot.fixCountdown.endsAtMs - store.now()) : 0;
  const inCoding = snapshot.stateId === CODING_STATE_ID;

  return (
    <section className="iw-root" aria-label="Interview workspace">
      <div className="iw-toolbar">
        <button type="button" onClick={onRun} disabled={!snapshot.runTestsEnabled || snapshot.running}>
          Run Tests
        </button>
        {snapshot.fixCountdown ? (
          <span className="iw-countdown" role="timer" data-low={remainingMs < 30_000} aria-label="Fix countdown">
            Fix countdown {formatCountdown(remainingMs)}
          </span>
        ) : null}
        {snapshot.fixStatus === "verified" ? <span className="iw-status">Fix verified</span> : null}
        {snapshot.fixStatus === "FIX_TIMEOUT" ? <span className="iw-status">Fix timed out</span> : null}
        {!inCoding ? <span className="iw-status">Tests run during the live coding stage</span> : null}
      </div>
      {snapshot.task ? <CodeEditor store={store} snapshot={snapshot} /> : null}
      {snapshot.testResults ? (
        <ul className="iw-results" aria-label="Test results">
          {snapshot.testResults.results.map((r) => (
            <li key={r.caseId} data-status={r.status}>
              {r.caseId}: {r.status}
              {r.code ? ` (${r.code})` : ""}
            </li>
          ))}
        </ul>
      ) : null}
      {snapshot.cards.length > 0 ? (
        <div className="iw-cards">
          {snapshot.cards.map((c) => (
            <article key={c.card_id} className="iw-card">
              <h3>{c.title}</h3>
              <p>{c.body}</p>
            </article>
          ))}
        </div>
      ) : null}
    </section>
  );
}

/**
 * Monaco configuration (Req 1.9, 10.2). GPU rendering is off so the Client_Shell
 * creates no WebGL/WebGPU context, and all assets are bundled locally (no CDN).
 * monaco-editor is only imported inside `loadMonaco`, so Node unit tests never load it.
 */

export const MONACO_EDITOR_OPTIONS = {
  experimentalGpuAcceleration: "off",
  automaticLayout: true,
  minimap: { enabled: false },
  fontLigatures: false,
} as const;

/** Local worker bundles resolved by the bundler (Vite `?worker`), never fetched from a CDN. */
export const MONACO_WORKER_MODULES = {
  editor: () => import("monaco-editor/esm/vs/editor/editor.worker?worker"),
  typescript: () => import("monaco-editor/esm/vs/language/typescript/ts.worker?worker"),
} as const;

const CDN_PATTERN = /^(https?:)?\/\//i;

/** True when a URL would load from a remote origin. Used to guard against CDN loaders. */
export function isRemoteUrl(url: string): boolean {
  return CDN_PATTERN.test(url);
}

export interface MonacoLoadOptions {
  /** Test seam: replaces the dynamic import. */
  importMonaco?: () => Promise<unknown>;
}

let cached: Promise<unknown> | undefined;

/** Lazily loads monaco-editor and installs local workers. Safe to call repeatedly. */
export function loadMonaco<T = typeof import("monaco-editor")>(opts: MonacoLoadOptions = {}): Promise<T> {
  if (!cached) {
    const importer = opts.importMonaco ?? (() => import("monaco-editor"));
    cached = (async () => {
      const [monaco, editorWorker, tsWorker] = await Promise.all([
        importer(),
        MONACO_WORKER_MODULES.editor(),
        MONACO_WORKER_MODULES.typescript(),
      ]);
      const Editor = (editorWorker as { default: new () => Worker }).default;
      const TS = (tsWorker as { default: new () => Worker }).default;
      (globalThis as { MonacoEnvironment?: unknown }).MonacoEnvironment = {
        getWorker: (_id: string, label: string) =>
          label === "typescript" || label === "javascript" ? new TS() : new Editor(),
      };
      return monaco;
    })();
  }
  return cached as Promise<T>;
}

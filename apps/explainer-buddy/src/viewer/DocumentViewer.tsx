// Document_Viewer panel (Requirements 1.9, 9.2, 9.3, 9.4, 9.5, 9.8, 9.10, 20.1-20.4; design "Document_Viewer").
//
// One page is shown at a time. The page is drawn by pdfjs-dist on a Canvas2D context (`canvas.getContext("2d")`,
// `page.render({ canvasContext, viewport })`); the pdfjs `TextLayer` lays transparent, selectable text spans over it
// (native text selection, Req 9.2). The Highlight_Overlay and the Figure_Region buttons are absolutely positioned
// CSS boxes inside the page container. Nothing here creates a WebGL, WebGL2 or WebGPU context (Req 1.9,
// vram-isolation-rules).
//
// The Study_Document bytes stay in memory: pdfjs receives its own copy of them and nothing is stored or uploaded
// apart from a Figure_Region JPEG crop (Req 2.15, 9.6).
//
// Events: the component owns one `createSelectionEmitter`, so `pdf_selection` (high, at most one per 500 ms) and
// `page_viewed` (low, at most one per 2,000 ms) leave through the `send` prop with the throttles of `selection.ts`.
// A completed pointer text selection is sent at once (Req 9.4); a keyboard selection is kept as the current
// selection and sent with the "Ask about this" control (Req 9.10). A Figure_Region button (click, Enter or Space)
// sends a `figure` selection (Req 9.5); after it is sent, the emitter forks the JPEG crop through the
// `uploadFigure` prop, which defaults to `cropAndUploadFigure` (Req 9.6, 9.7).
//
// All decisions (zoom clamp and steps, page clamp, page-jump parsing, keyboard shortcuts, selection rects to
// Normalized_BBoxes, equation detection, overlay geometry) live in `viewerControls.ts`. `DocumentViewerBody` is the
// hook-free markup, a pure function of its props, so tests can walk the element tree without react-dom.
import type { PDFDocumentProxy, PDFPageProxy, RenderTask, TextLayer } from "pdfjs-dist";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type Ref,
} from "react";
import { loadPdfjs, type PdfjsModule } from "../extraction/pdfjsAssets.js";
import type { ExtractedDocument, ExtractedPage, NormalizedBBox } from "../extraction/types.js";
import type { ScrollTarget } from "../workspace/store.js";
import { cropAndUploadFigure } from "./figureCrop.js";
import { VIEWER_ZOOM_RANGE, type AppliedHighlight } from "./highlightOverlay.js";
import { createSelectionEmitter, type SelectionEmitter, type SelectionInput, type ViewerWorldEvent } from "./selection.js";
import {
  DEFAULT_ZOOM,
  buildPageModel,
  canvasBackingSize,
  clampPage,
  clampZoom,
  figureSelectionInput,
  learnerSelectionFromEvent,
  parsePageJump,
  scrollBehaviorFor,
  selectionSummary,
  textSelectionInput,
  viewerKeyAction,
  zoomIn,
  zoomOut,
  type LearnerSelection,
  type ViewerFigureButton,
  type ViewerPageModel,
} from "./viewerControls.js";
import styles from "./DocumentViewer.module.css";

// ---------------------------------------------------------------------------------------------
// pdfjs document handle
// ---------------------------------------------------------------------------------------------

/** An open Study_Document for rendering. */
export interface OpenedStudyDocument {
  pdfjs: PdfjsModule;
  pdf: PDFDocumentProxy;
  /** Releases the worker-side document. */
  destroy(): Promise<void>;
}

/** Opens the Study_Document bytes with the locally bundled pdfjs-dist (Req 19.2). pdfjs gets its own copy. */
export async function openStudyDocument(bytes: Uint8Array): Promise<OpenedStudyDocument> {
  const { pdfjs, documentParams } = await loadPdfjs();
  // pdfjs may transfer (detach) the buffer it is given, so it receives a copy.
  const task = pdfjs.getDocument({
    ...documentParams,
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  });
  try {
    const pdf = await task.promise;
    return { pdfjs, pdf, destroy: () => task.destroy() };
  } catch (err) {
    void task.destroy().catch(() => undefined);
    throw err;
  }
}

/** Crops a Figure_Region and uploads it; never awaited by the viewer, failures are dropped (Req 9.7). */
export type UploadFigure = (page: PDFPageProxy, bbox: NormalizedBBox) => Promise<unknown>;

const defaultUploadFigure: UploadFigure = (page, bbox) => cropAndUploadFigure(page, bbox);

const defaultNow = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

const noop = (): void => undefined;

// ---------------------------------------------------------------------------------------------
// Reduced motion
// ---------------------------------------------------------------------------------------------

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function reducedMotionQuery(): MediaQueryList | null {
  return typeof globalThis.matchMedia === "function" ? globalThis.matchMedia(REDUCED_MOTION_QUERY) : null;
}

/** True when the Learner prefers reduced motion (Req 20.4); follows changes of the system setting. */
export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mq = reducedMotionQuery();
      mq?.addEventListener("change", onChange);
      return () => mq?.removeEventListener("change", onChange);
    },
    () => reducedMotionQuery()?.matches ?? false,
    () => false,
  );
}

// ---------------------------------------------------------------------------------------------
// Hook-free markup
// ---------------------------------------------------------------------------------------------

export interface DocumentViewerRefs {
  scroller?: Ref<HTMLDivElement>;
  page?: Ref<HTMLDivElement>;
  canvas?: Ref<HTMLCanvasElement>;
  textLayer?: Ref<HTMLDivElement>;
}

export interface DocumentViewerBodyProps {
  /** Base for element ids. */
  idBase: string;
  title: string;
  pageCount: number;
  /** Zero-based page index. */
  page: number;
  /** Zoom in percent, 50-300. */
  zoom: number;
  model: ViewerPageModel;
  pageJumpText: string;
  /** Loading, error or page-jump message; empty when there is nothing to report. */
  statusText: string;
  /** Description of the current Learner_Selection, shown next to "Ask about this". */
  selectionText: string;
  reducedMotion: boolean;
  refs?: DocumentViewerRefs;
  onPrevPage: () => void;
  onNextPage: () => void;
  onPageJumpTextChange: (text: string) => void;
  onPageJumpSubmit: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onAsk: () => void;
  onFigureSelect: (figure: ViewerFigureButton) => void;
  onTextPointerUp?: () => void;
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void;
  onKeyUp?: (e: KeyboardEvent<HTMLElement>) => void;
}

const cx = (...names: (string | undefined | false)[]): string => names.filter(Boolean).join(" ");

const px = (r: { left: number; top: number; width: number; height: number }): CSSProperties => ({
  left: `${r.left}px`,
  top: `${r.top}px`,
  width: `${r.width}px`,
  height: `${r.height}px`,
});

/** Markup of the Document_Viewer: a pure function of its props. */
export function DocumentViewerBody(p: DocumentViewerBodyProps) {
  const { idBase, pageCount, page, zoom, model, refs } = p;
  const jumpId = `${idBase}-jump`;
  const jumpHintId = `${idBase}-jump-hint`;
  const zoomId = `${idBase}-zoom`;
  const selectionId = `${idBase}-selection`;
  const { layout } = model;
  const pageStyle = {
    width: `${layout.width}px`,
    height: `${layout.height}px`,
    "--scale-factor": String(layout.scale),
  } as CSSProperties;
  return (
    <section
      className={styles.root}
      aria-label={`Document viewer: ${p.title}`}
      data-reduced-motion={p.reducedMotion ? "true" : "false"}
      onKeyDown={p.onKeyDown}
      onKeyUp={p.onKeyUp}
    >
      <div className={styles.toolbar} role="toolbar" aria-label="Document controls">
        <div className={styles.group}>
          <button type="button" onClick={p.onPrevPage} disabled={page <= 0} aria-label="Previous page">
            Previous
          </button>
          <form
            className={styles.pageJump}
            aria-label="Go to page"
            onSubmit={(e) => {
              e.preventDefault();
              p.onPageJumpSubmit();
            }}
          >
            <label htmlFor={jumpId}>Page</label>
            <input
              id={jumpId}
              className={styles.pageJumpInput}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              aria-describedby={jumpHintId}
              value={p.pageJumpText}
              onChange={(e) => p.onPageJumpTextChange(e.target.value)}
            />
            <span id={jumpHintId}>of {pageCount}</span>
            <button type="submit" aria-label="Go to page number">
              Go
            </button>
          </form>
          <button type="button" onClick={p.onNextPage} disabled={page >= pageCount - 1} aria-label="Next page">
            Next
          </button>
        </div>
        <div className={styles.group} role="group" aria-labelledby={zoomId}>
          <button type="button" onClick={p.onZoomOut} disabled={zoom <= VIEWER_ZOOM_RANGE.min} aria-label="Zoom out">
            −
          </button>
          <span id={zoomId} className={styles.zoomValue} data-testid="dv-zoom">
            Zoom {zoom}%
          </span>
          <button type="button" onClick={p.onZoomIn} disabled={zoom >= VIEWER_ZOOM_RANGE.max} aria-label="Zoom in">
            +
          </button>
        </div>
        <div className={styles.group}>
          <button type="button" className={styles.ask} onClick={p.onAsk} aria-describedby={selectionId}>
            Ask about this
          </button>
          <span id={selectionId} className={styles.selection} data-testid="dv-selection">
            {p.selectionText}
          </span>
        </div>
      </div>

      <p className={styles.status} role="status" data-testid="dv-status">
        {p.statusText}
      </p>

      <div
        ref={refs?.scroller}
        className={styles.scroller}
        role="region"
        aria-label={`Page ${page + 1} of ${pageCount}`}
        tabIndex={0}
      >
        <div ref={refs?.page} className={styles.page} style={pageStyle} data-page={page}>
          <canvas
            ref={refs?.canvas}
            className={styles.canvas}
            style={{ width: `${layout.width}px`, height: `${layout.height}px` }}
            aria-hidden="true"
          />
          <div ref={refs?.textLayer} className={styles.textLayer} onPointerUp={p.onTextPointerUp} />
          <div className={styles.highlightLayer}>
            {model.highlights.map((h) => (
              <div
                key={h.key}
                className={cx(styles.highlight, h.current && styles.highlightCurrent)}
                style={px(h.rect)}
                role="img"
                aria-label="Tutor highlight"
                data-current={h.current ? "true" : "false"}
              >
                <span className={styles.highlightLabel} aria-hidden="true">
                  Tutor highlight
                </span>
              </div>
            ))}
          </div>
          <div className={styles.figureLayer}>
            {model.figures.map((f) => (
              <button
                key={f.key}
                type="button"
                className={cx(styles.figureButton, f.selected && styles.figureSelected)}
                style={px(f.rect)}
                aria-label={f.label}
                aria-pressed={f.selected}
                onClick={() => p.onFigureSelect(f)}
              >
                <span className={styles.figureTag} aria-hidden="true">
                  Figure {f.number}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Stateful component
// ---------------------------------------------------------------------------------------------

export interface DocumentViewerProps {
  /** The Extracted_Document of the Study_Document (page sizes, Equation_Blocks, Figure_Regions). */
  doc: ExtractedDocument;
  /** The Study_Document bytes, held in memory only (Req 2.15); null shows the overlays without a page image. */
  bytes: Uint8Array | null;
  /** Receives each `pdf_selection` and `page_viewed` WORLD_EVENT (for `AppPanelProps.send`). */
  send: (event: ViewerWorldEvent) => void;
  /** Zero-based page; controlled when set, else the viewer keeps its own page. */
  page?: number;
  onPageChange?: (page: number) => void;
  /** Zoom percent; controlled when set, else the viewer keeps its own zoom (starting at 100). */
  zoom?: number;
  onZoomChange?: (zoom: number) => void;
  /** Visible highlights from the workspace snapshot, oldest first. */
  highlights?: readonly AppliedHighlight[];
  /** Newest visible highlight. */
  highlight?: AppliedHighlight | null;
  /** Scrolls to `page` and the newest highlight whenever `seq` changes (Req 10.1). */
  scrollTarget?: ScrollTarget | null;
  /** Overrides the `prefers-reduced-motion` media query (Req 20.4). */
  reducedMotion?: boolean;
  /** Called with each Learner_Selection after its `pdf_selection` event was sent. */
  onSelection?: (selection: LearnerSelection) => void;
  /** Figure crop and upload; defaults to `cropAndUploadFigure` (Req 9.6, 9.7). */
  uploadFigure?: UploadFigure;
  /** Millisecond clock for the throttles; defaults to `performance.now()`. */
  now?: () => number;
  /** Opens the bytes for rendering; defaults to `openStudyDocument`. */
  openDocument?: (bytes: Uint8Array) => Promise<OpenedStudyDocument>;
}

/** US Letter in PDF points, used only when the Extracted_Document lacks the page. */
const FALLBACK_PAGE_SIZE = { width: 612, height: 792 } as const;

function pageOf(doc: ExtractedDocument, index: number): ExtractedPage {
  return (
    doc.pages.find((pg) => pg.index === index) ?? {
      index,
      ...FALLBACK_PAGE_SIZE,
      textBlocks: [],
      equationBlocks: [],
      figures: [],
    }
  );
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as { tagName?: unknown; isContentEditable?: unknown } | null;
  if (el === null || typeof el !== "object") return false;
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable === true;
}

type LoadState = "idle" | "loading" | "ready" | "error";
type RenderState = "idle" | "rendering" | "ready" | "error";

/** Status line text for the document and page state. */
export function viewerStatusText(load: LoadState, render: RenderState, page: number): string {
  if (load === "idle") return "The document file is not loaded. Figures can still be selected.";
  if (load === "loading") return "Loading document…";
  if (load === "error") return "Could not open the document.";
  if (render === "error") return `Could not render page ${page + 1}.`;
  return "";
}

export function DocumentViewer(props: DocumentViewerProps) {
  const { doc } = props;
  const docId = doc.docId;
  const pageCount = Math.max(1, doc.pageCount);

  const latest = useRef(props);
  latest.current = props;

  const [innerPage, setInnerPage] = useState(() => clampPage(props.page ?? 0, pageCount));
  const page = clampPage(props.page ?? innerPage, pageCount);
  const [innerZoom, setInnerZoom] = useState(() => clampZoom(props.zoom ?? DEFAULT_ZOOM));
  const zoom = clampZoom(props.zoom ?? innerZoom);

  const systemReducedMotion = usePrefersReducedMotion();
  const reducedMotion = props.reducedMotion ?? systemReducedMotion;

  const [selection, setSelection] = useState<SelectionInput | null>(null);
  // A selection belongs to one document and page; it is dropped when either changes.
  const current = selection !== null && selection.docId === docId && selection.page === page ? selection : null;

  const [notice, setNotice] = useState<string | null>(null);
  const [jumpText, setJumpText] = useState(String(page + 1));
  const [jumpFor, setJumpFor] = useState(page);
  if (jumpFor !== page) {
    setJumpFor(page);
    setJumpText(String(page + 1));
    setNotice(null);
  }

  const [opened, setOpened] = useState<OpenedStudyDocument | null>(null);
  const [loadState, setLoadState] = useState<LoadState>(props.bytes === null ? "idle" : "loading");
  const [renderState, setRenderState] = useState<RenderState>("idle");

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const openedRef = useRef<OpenedStudyDocument | null>(null);
  const emitterRef = useRef<SelectionEmitter | null>(null);
  const handledScrollSeq = useRef<number | null>(null);
  const pendingScroll = useRef(false);

  const pageData = pageOf(doc, page);
  const model = buildPageModel({
    docId,
    page: pageData,
    zoom,
    highlights: props.highlights ?? [],
    currentHighlight: props.highlight ?? null,
    selection: current,
  });
  const scale = model.layout.scale;

  // --- events -------------------------------------------------------------------------------

  const getEmitter = useCallback((): SelectionEmitter => {
    emitterRef.current ??= createSelectionEmitter({
      now: () => (latest.current.now ?? defaultNow)(),
      send: (event) => {
        latest.current.send(event);
        if (event.subtype === "pdf_selection") {
          latest.current.onSelection?.(learnerSelectionFromEvent(event, (latest.current.now ?? defaultNow)()));
        }
      },
      onFigureSelected: (fig) => {
        const handle = openedRef.current;
        if (handle === null || fig.docId !== latest.current.doc.docId) return;
        const upload = latest.current.uploadFigure ?? defaultUploadFigure;
        void handle.pdf
          .getPage(fig.page + 1)
          .then((pdfPage) => upload(pdfPage, fig.bbox))
          .catch(noop);
      },
    });
    return emitterRef.current;
  }, []);

  useEffect(
    () => () => {
      emitterRef.current?.dispose();
      emitterRef.current = null;
    },
    [],
  );

  // Req 9.8: the visible page changed (the emitter drops repeats of the same page).
  useEffect(() => {
    getEmitter().pageViewed(docId, page);
  }, [docId, page, getEmitter]);

  // --- navigation ---------------------------------------------------------------------------

  const shownPage = useRef(page);
  shownPage.current = page;

  const goToPage = useCallback((target: number) => {
    const next = clampPage(target, Math.max(1, latest.current.doc.pageCount));
    if (next === shownPage.current) return;
    setInnerPage(next);
    latest.current.onPageChange?.(next);
  }, []);

  const setZoom = useCallback((target: number) => {
    const next = clampZoom(target);
    setInnerZoom(next);
    latest.current.onZoomChange?.(next);
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    const action = viewerKeyAction(
      e.key,
      { page, pageCount, zoom },
      { altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, editable: isEditableTarget(e.target) },
    );
    if (action === null) return;
    e.preventDefault();
    if (action.type === "page") goToPage(action.page);
    else setZoom(action.zoom);
  };

  const onPageJumpSubmit = (): void => {
    const target = parsePageJump(jumpText, pageCount);
    if (target === null) {
      setNotice(`Enter a page number from 1 to ${pageCount}.`);
      return;
    }
    setNotice(null);
    if (target === page) setJumpText(String(page + 1));
    else goToPage(target);
  };

  // --- selection ----------------------------------------------------------------------------

  /** The DOM text selection inside the text layer, mapped to the page; null when there is none. */
  const readTextSelection = (): SelectionInput | null => {
    const host = textLayerRef.current;
    const pageEl = pageRef.current;
    const sel = host?.ownerDocument.getSelection() ?? null;
    if (host === null || pageEl === null || sel === null || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    if (!host.contains(range.commonAncestorContainer)) return null;
    return textSelectionInput({
      docId,
      page,
      text: sel.toString(),
      rects: Array.from(range.getClientRects()),
      pageRect: pageEl.getBoundingClientRect(),
      equationBlocks: pageData.equationBlocks,
    });
  };

  const emit = (input: SelectionInput): void => {
    setSelection(input);
    if (!getEmitter().select(input)) setNotice("This selection could not be sent.");
  };

  // Req 9.4: a completed pointer selection is sent at once.
  const onTextPointerUp = (): void => {
    const input = readTextSelection();
    if (input !== null) {
      setNotice(null);
      emit(input);
    }
  };

  // A keyboard selection (Shift + arrows) becomes the current selection for "Ask about this".
  const onKeyUp = (e: KeyboardEvent<HTMLElement>): void => {
    if (!e.shiftKey && e.key !== "Shift") return;
    const input = readTextSelection();
    if (input !== null) setSelection(input);
  };

  // Req 9.10: emits the current Learner_Selection without a pointer.
  const onAsk = (): void => {
    const input = readTextSelection() ?? current;
    if (input === null) {
      setNotice("Select text or a figure on the page first.");
      return;
    }
    setNotice(null);
    emit(input);
  };

  // Req 9.5: click, Enter or Space on a Figure_Region button.
  const onFigureSelect = (figure: ViewerFigureButton): void => {
    textLayerRef.current?.ownerDocument.getSelection()?.removeAllRanges();
    setNotice(null);
    emit(figureSelectionInput(docId, page, figure));
  };

  // --- document and page rendering ----------------------------------------------------------

  useEffect(() => {
    const bytes = props.bytes;
    setOpened(null);
    setRenderState("idle");
    if (bytes === null) {
      setLoadState("idle");
      return;
    }
    setLoadState("loading");
    let cancelled = false;
    let handle: OpenedStudyDocument | null = null;
    const open = latest.current.openDocument ?? openStudyDocument;
    open(bytes).then(
      (o) => {
        if (cancelled) {
          void o.destroy().catch(noop);
          return;
        }
        handle = o;
        openedRef.current = o;
        setOpened(o);
        setLoadState("ready");
      },
      () => {
        if (!cancelled) setLoadState("error");
      },
    );
    return () => {
      cancelled = true;
      if (handle !== null) {
        if (openedRef.current === handle) openedRef.current = null;
        void handle.destroy().catch(noop);
      }
    };
  }, [props.bytes]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const textHost = textLayerRef.current;
    if (opened === null || canvas === null || textHost === null) return;
    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let textLayer: TextLayer | null = null;
    setRenderState("rendering");
    void (async () => {
      const pdfPage = await opened.pdf.getPage(page + 1);
      if (cancelled) return;
      const viewport = pdfPage.getViewport({ scale });
      const ctx = canvas.getContext("2d"); // Canvas2D only (Req 1.9)
      if (ctx === null) throw new Error("Canvas2D is unavailable");
      const backing = canvasBackingSize(viewport.width, viewport.height, globalThis.devicePixelRatio ?? 1);
      canvas.width = backing.width;
      canvas.height = backing.height;
      renderTask = pdfPage.render(
        backing.ratio === 1
          ? { canvasContext: ctx, viewport }
          : { canvasContext: ctx, viewport, transform: [backing.ratio, 0, 0, backing.ratio, 0, 0] },
      );
      textHost.replaceChildren();
      textLayer = new opened.pdfjs.TextLayer({
        textContentSource: pdfPage.streamTextContent(),
        container: textHost,
        viewport,
      });
      await Promise.all([renderTask.promise, textLayer.render()]);
      if (!cancelled) setRenderState("ready");
    })().catch(() => {
      if (!cancelled) setRenderState("error");
    });
    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayer?.cancel();
    };
  }, [opened, page, scale]);

  // --- scrolling ----------------------------------------------------------------------------

  // A new scroll target (one per applied highlight) switches to its page and scrolls the highlight into view.
  const target = props.scrollTarget ?? null;
  useEffect(() => {
    if (target === null || target.docId !== docId || handledScrollSeq.current === target.seq) return;
    handledScrollSeq.current = target.seq;
    pendingScroll.current = true;
    goToPage(target.page);
  }, [target?.seq, target?.docId, target?.page, docId, goToPage]);

  // A page change starts at the top of the page.
  useEffect(() => {
    scrollerRef.current?.scrollTo?.({ top: 0, left: 0, behavior: "instant" });
  }, [page]);

  // Runs after every render: performs a pending highlight scroll once the target page is shown.
  useEffect(() => {
    if (!pendingScroll.current) return;
    if (target !== null && clampPage(target.page, pageCount) !== page) return;
    pendingScroll.current = false;
    const pageEl = pageRef.current;
    const el = pageEl?.querySelector<HTMLElement>('[data-current="true"]') ?? pageEl;
    el?.scrollIntoView?.({ behavior: scrollBehaviorFor(reducedMotion), block: "center", inline: "nearest" });
  });

  const idBase = `dv${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;

  return (
    <DocumentViewerBody
      idBase={idBase}
      title={doc.title}
      pageCount={pageCount}
      page={page}
      zoom={zoom}
      model={model}
      pageJumpText={jumpText}
      statusText={notice ?? viewerStatusText(loadState, renderState, page)}
      selectionText={selectionSummary(current)}
      reducedMotion={reducedMotion}
      refs={{ scroller: scrollerRef, page: pageRef, canvas: canvasRef, textLayer: textLayerRef }}
      onPrevPage={() => goToPage(page - 1)}
      onNextPage={() => goToPage(page + 1)}
      onPageJumpTextChange={setJumpText}
      onPageJumpSubmit={onPageJumpSubmit}
      onZoomIn={() => setZoom(zoomIn(zoom))}
      onZoomOut={() => setZoom(zoomOut(zoom))}
      onAsk={onAsk}
      onFigureSelect={onFigureSelect}
      onTextPointerUp={onTextPointerUp}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
    />
  );
}

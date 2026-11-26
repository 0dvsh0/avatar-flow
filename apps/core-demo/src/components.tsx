import type { AppPanelProps } from "@avatar-flow/core";
import { useSyncExternalStore } from "react";
import { demoStore, type DemoSnapshot, type DemoStore } from "./store.js";

function useDemoSnapshot(store: DemoStore): DemoSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/** Reads the same store instance the plugin handlers write to (the `snapshot` prop is the FSM snapshot, unused here). */
export function Workspace(_props: AppPanelProps<any>) {
  const snapshot = useDemoSnapshot(demoStore);
  return (
    <section className="core-demo-workspace" aria-label="Core demo workspace" style={{ position: "relative" }}>
      <div className="core-demo-cards">
        {snapshot.cards.map((c) => (
          <article key={c.card_id} className="core-demo-card">
            <h3>{c.title}</h3>
            <p>{c.body}</p>
          </article>
        ))}
      </div>
      {Object.entries(snapshot.code).map(([name, text]) => (
        <pre key={name} className="core-demo-code" data-file={name}>
          {text}
        </pre>
      ))}
      {snapshot.highlights.map((h, i) => (
        <div
          key={i}
          className="core-demo-highlight"
          style={{
            position: "absolute",
            left: `${h.bbox[0] * 100}%`,
            top: `${h.bbox[1] * 100}%`,
            width: `${(h.bbox[2] - h.bbox[0]) * 100}%`,
            height: `${(h.bbox[3] - h.bbox[1]) * 100}%`,
            outline: "2px solid #ffcc00",
          }}
        />
      ))}
    </section>
  );
}

export function Hud(_props: AppPanelProps<any>) {
  const snapshot = useDemoSnapshot(demoStore);
  return (
    <div className="core-demo-hud" role="status">
      cards: {snapshot.cards.length} · highlights: {snapshot.highlights.length}
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import styles from "../styles/shell.module.css";
import { formatFps, formatMs } from "./format.js";
import { HUD_REFRESH_MS, type HudMetrics } from "./types.js";

/** Debug HUD (Req 31.15). Displays the latest metrics, refreshed at least once per second. */
export function DebugHud({ enabled, metrics }: { enabled: boolean; metrics: HudMetrics }) {
  const latest = useRef(metrics);
  latest.current = metrics;
  const [shown, setShown] = useState(metrics);

  useEffect(() => {
    if (!enabled) return;
    setShown(latest.current);
    const id = setInterval(() => setShown(latest.current), HUD_REFRESH_MS);
    return () => clearInterval(id);
  }, [enabled]);

  if (!enabled) return null;
  const stages = Object.entries(shown.stages);
  return (
    <dl className={styles.hud}>
      <dt>Frame rate</dt>
      <dd>{formatFps(shown.fps)}</dd>
      <dt>Chunk latency (mean)</dt>
      <dd>{formatMs(shown.meanChunkLatencyMs)}</dd>
      <dt>Barge-in flush</dt>
      <dd>{formatMs(shown.flushLatencyMs)}</dd>
      {stages.map(([name, ms]) => (
        <div key={name} className={styles.hudRow}>
          <dt>{name}</dt>
          <dd>{formatMs(ms)}</dd>
        </div>
      ))}
    </dl>
  );
}

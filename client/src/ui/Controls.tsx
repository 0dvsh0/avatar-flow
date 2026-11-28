import styles from "../styles/shell.module.css";
import { isStartDisabled } from "./format.js";
import type { ConnectionState } from "./types.js";

export interface ControlsProps {
  state: ConnectionState;
  startDisabled?: boolean;
  onStart: () => void;
  onEnd: () => void;
  captionsEnabled: boolean;
  onToggleCaptions: (enabled: boolean) => void;
  hudEnabled: boolean;
  onToggleHud: (enabled: boolean) => void;
}

export function Controls(p: ControlsProps) {
  return (
    <div className={styles.controls}>
      <button
        type="button"
        className={styles.primary}
        disabled={isStartDisabled(p.state) || Boolean(p.startDisabled)}
        onClick={p.onStart}
      >
        Start
      </button>
      <button type="button" disabled={p.state === "idle"} onClick={p.onEnd}>
        End
      </button>
      <label className={styles.toggle}>
        <input type="checkbox" checked={p.captionsEnabled} onChange={(e) => p.onToggleCaptions(e.target.checked)} />
        Captions
      </label>
      <label className={styles.toggle}>
        <input type="checkbox" checked={p.hudEnabled} onChange={(e) => p.onToggleHud(e.target.checked)} />
        Debug HUD
      </label>
    </div>
  );
}

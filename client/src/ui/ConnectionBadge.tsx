import styles from "../styles/shell.module.css";
import { CONNECTION_LABELS } from "./format.js";
import type { ConnectionState } from "./types.js";

export function ConnectionBadge({ state }: { state: ConnectionState }) {
  return (
    <span className={`${styles.badge} ${styles[`badge_${state}`]}`} role="status" aria-live="polite" data-state={state}>
      {CONNECTION_LABELS[state]}
    </span>
  );
}

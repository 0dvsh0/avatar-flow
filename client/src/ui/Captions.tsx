import styles from "../styles/shell.module.css";

/** Shows the latest Clause text; the parent sets `text` from `clause_started` events (see `nextCaption`). */
export function Captions({ enabled, text }: { enabled: boolean; text: string }) {
  if (!enabled) return null;
  return (
    <p className={styles.captions} aria-live="polite">
      {text}
    </p>
  );
}

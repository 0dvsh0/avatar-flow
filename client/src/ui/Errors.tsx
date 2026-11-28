import styles from "../styles/shell.module.css";
import { errorInputLabel } from "./format.js";
import type { UiError } from "./types.js";

export function Errors({ errors }: { errors: readonly UiError[] }) {
  if (errors.length === 0) return null;
  return (
    <ul className={styles.errors} role="alert">
      {errors.map((e) => {
        const label = errorInputLabel(e.input);
        const prefix = `${label}: `;
        const message = e.message.startsWith(prefix) ? e.message.slice(prefix.length) : e.message;
        return (
          <li key={e.id}>
            <strong>{label}:</strong> {message}
          </li>
        );
      })}
    </ul>
  );
}

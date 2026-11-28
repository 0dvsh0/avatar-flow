import type { ReactNode } from "react";
import styles from "../styles/shell.module.css";

export interface ShellLayoutProps {
  /** Header slot: Connection_State display and controls. */
  header: ReactNode;
  setup?: ReactNode;
  video: ReactNode;
  captions?: ReactNode;
  errors?: ReactNode;
  /** Layout slot for the App_Plugin workspace panel (Req 31.13). */
  workspace: ReactNode;
  /** Layout slot for the App_Plugin HUD and debug HUD (Req 31.13). */
  hud: ReactNode;
}

/** Grid layout in which workspace and HUD occupy their own cells, so they never overlap the video or header. */
export function ShellLayout(p: ShellLayoutProps) {
  return (
    <div className={styles.layout}>
      <header className={styles.header}>{p.header}</header>
      <section className={styles.stage}>
        <div className={styles.videoFrame}>{p.video}</div>
        {p.captions}
        {p.errors}
        {p.setup}
      </section>
      <aside className={styles.workspace} data-slot="workspace">
        {p.workspace}
      </aside>
      <aside className={styles.hudSlot} data-slot="hud">
        {p.hud}
      </aside>
    </div>
  );
}

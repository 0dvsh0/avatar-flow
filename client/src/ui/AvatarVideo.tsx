import { forwardRef } from "react";
import styles from "../styles/shell.module.css";

/** Native `<video>` for the remote avatar stream (Req 31.1). The parent attaches `srcObject` via the ref. */
export const AvatarVideo = forwardRef<HTMLVideoElement>(function AvatarVideo(_props, ref) {
  return <video ref={ref} className={styles.video} autoPlay playsInline />;
});

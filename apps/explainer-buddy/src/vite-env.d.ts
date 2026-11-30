// Ambient declarations for the Vite features this app uses. The app loads styles
// only from `.css` and `.module.css` files (Requirement 1.8).

declare module "*.module.css" {
  const classes: { readonly [className: string]: string };
  export default classes;
}

declare module "*.css";

interface ImportMetaGlobOptions {
  eager?: boolean;
  import?: string;
  query?: string | Record<string, string>;
  exhaustive?: boolean;
}

interface ImportMeta {
  /** Vite `import.meta.glob`; transformed at build time, undefined outside Vite. */
  glob<T = unknown>(pattern: string | string[], options: ImportMetaGlobOptions & { eager: true }): Record<string, T>;
}

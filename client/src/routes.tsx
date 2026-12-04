import type { PluginGraphFindings } from "@avatar-flow/core";
import { Link, Route, Routes, useParams } from "react-router-dom";
import { BrowserBuddyPage } from "./plugins/BrowserBuddyPage";
import { PluginShell } from "./plugins/PluginShell";
import { REGISTERED_PLUGINS, registeredIds, resolvePlugin, type PluginResolution } from "./plugins/registry";
import shell from "./styles/shell.module.css";

function FindingList({ groups, label }: { groups: readonly PluginGraphFindings[]; label: string }) {
  return (
    <ul aria-label={label}>
      {groups.flatMap((g) =>
        g.findings.map((f, i) => (
          <li key={`${g.scenarioId}:${f.code}:${f.path}:${i}`}>
            [{g.scenarioId}] {f.code} ({f.severity}) at {f.path}: {f.message}
          </li>
        )),
      )}
    </ul>
  );
}

/** `/app/:id`: resolve, validate, then mount. Nothing is mounted and no Session starts on any error. */
export function PluginRoute() {
  const { id = "" } = useParams();
  return <PluginResolutionView r={resolvePlugin(id, REGISTERED_PLUGINS)} />;
}

/** Renders a resolution: the plugin shell on success, otherwise the error page. */
export function PluginResolutionView({ r }: { r: PluginResolution }) {
  switch (r.kind) {
    case "ok":
      return <PluginShell key={r.plugin.id} plugin={r.plugin} warnings={r.warnings} />;
    case "unknown":
      return (
        <main className={shell.errors} role="alert">
          <h1>Unknown app</h1>
          <p>{r.message}</p>
          <AppLinks />
        </main>
      );
    case "contract":
      return (
        <main role="alert">
          <h1>App "{r.id}" cannot load</h1>
          <ul>
            {r.errors.map((e, i) => (
              <li key={`${e.field}:${i}`}>
                {e.field}: {e.message}
              </li>
            ))}
          </ul>
        </main>
      );
    case "graph":
      return (
        <main role="alert">
          <h1>App "{r.id}" has scenario graph errors</h1>
          <FindingList groups={r.errors} label="Graph errors" />
        </main>
      );
  }
}

function AppLinks() {
  const ids = registeredIds(REGISTERED_PLUGINS);
  if (ids.length === 0) return <p>No apps are registered.</p>;
  return (
    <ul>
      {ids.map((id) => (
        <li key={id}>
          <Link to={`/app/${encodeURIComponent(id)}`}>{id}</Link>
        </li>
      ))}
    </ul>
  );
}

function Home() {
  return <PluginResolutionView r={resolvePlugin("skinwalker-interviewer", REGISTERED_PLUGINS)} />;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<Home />} caseSensitive />
      <Route path="/app/browser-buddy" element={<BrowserBuddyPage />} caseSensitive />
      <Route path="/app/:id" element={<PluginRoute />} caseSensitive />
      <Route path="*" element={<Home />} />
    </Routes>
  );
}

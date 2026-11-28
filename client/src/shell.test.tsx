import type { PluginGraphFindings } from "@avatar-flow/core";
import { renderToString } from "react-dom/server";
import { StaticRouter } from "react-router-dom/server";
import { describe, expect, it } from "vitest";
import { Errors } from "./ui/Errors";
import { PluginResolutionView } from "./routes";
import { resolvePlugin, type PluginResolution } from "./plugins/registry";

function render(r: PluginResolution): string {
  return renderToString(
    <StaticRouter location="/">
      <PluginResolutionView r={r} />
    </StaticRouter>,
  );
}

// Requirements 17.5, 17.7, 17.8: plugin-load error display.
describe("plugin-load error pages", () => {
  it("unknown id: names the id, lists registered ids as links, mounts nothing", () => {
    const html = render(resolvePlugin("nope"));
    expect(html).toContain("Unknown app");
    expect(html).toContain("&quot;nope&quot;");
    expect(html).toContain('href="/app/core-demo"');
    expect(html).toContain('href="/app/skinwalker-interviewer"');
    expect(html).toContain('role="alert"');
  });

  it("skinwalker-interviewer mounts the interview setup form, workspace, and rubric HUD", () => {
    const r = resolvePlugin("skinwalker-interviewer");
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    const html = render(r);
    expect(html).toContain("Skinwalker Interviewer");
    expect(html).toContain("Job description");
    expect(html).toContain("Interview mode");
    expect(html).toContain("Interview rubric");
    const startButtons = html.match(/<button[^>]*>Start<\/button>/g) ?? [];
    expect(startButtons.length).toBe(2);
    expect(startButtons.every((b) => b.includes("disabled"))).toBe(true);
  });

  it("explainer-buddy mounts the study setup form, tutor workspace and mastery HUD", () => {
    const r = resolvePlugin("explainer-buddy");
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    const html = render(r);
    expect(html).toContain("Explainer Buddy");
    expect(html).toContain("Tutor workspace");
    expect(html).toContain("Mastery progress");
    expect(html).toContain("Warm Tutor");
  });

  it("Errors avoids duplicating the input label prefix", () => {
    const html = renderToString(
      <Errors errors={[{ id: "1", input: "portrait", message: "Portrait: no face was found [NO_FACE]." }]} />,
    ).replaceAll("<!-- -->", "");
    expect(html).toContain("<strong>Portrait:</strong> no face was found [NO_FACE].");
    expect(html).not.toContain("Portrait:</strong> Portrait:");
  });

  it("contract failure: names the app and each failing field", () => {
    const r = resolvePlugin("bad", [{ id: "bad" }]);
    expect(r.kind).toBe("contract");
    if (r.kind !== "contract") return;
    const html = render(r);
    expect(html).toContain("cannot load");
    expect(html).toContain("bad");
    for (const e of r.errors) expect(html).toContain(e.field);
  });

  it("graph failure: lists scenario id, finding code, severity and path", () => {
    const errors: PluginGraphFindings[] = [
      {
        scenarioId: "scn-1",
        findings: [{ code: "UNREACHABLE_STATE", severity: "error", path: "states.x", message: "x is unreachable" }],
      } as unknown as PluginGraphFindings,
    ];
    const html = render({ kind: "graph", id: "g", errors, warnings: [], message: "m" });
    expect(html).toContain("scenario graph errors");
    expect(html).toContain("scn-1");
    expect(html).toContain("UNREACHABLE_STATE");
    expect(html).toContain("states.x");
    expect(html).toContain("x is unreachable");
  });
});


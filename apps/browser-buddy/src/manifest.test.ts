import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const manifest = JSON.parse(readFileSync(new URL("../extension/manifest.json", import.meta.url), "utf8"));

describe("Manifest V3 contract", () => {
  it("is a valid MV3 manifest with a service worker, side panel and content script", () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.background.service_worker).toBe("background.js");
    expect(manifest.side_panel.default_path).toBe("sidepanel.html");
    expect(manifest.content_scripts[0].js).toEqual(["content.js"]);
  });

  it("requests only the permissions the Buddy needs", () => {
    expect([...manifest.permissions].sort()).toEqual(
      ["activeTab", "alarms", "downloads", "notifications", "offscreen", "sidePanel", "storage", "tabs"],
    );
    for (const h of manifest.host_permissions as string[]) {
      expect(h).toMatch(/^(http:\/\/(127\.0\.0\.1|localhost):8001|https:\/\/(html\.duckduckgo\.com|api\.duckduckgo\.com|en\.wikipedia\.org|api\.github\.com))\/\*$/u);
    }
  });

  it("forbids remote code: scripts only from the extension itself", () => {
    const csp: string = manifest.content_security_policy.extension_pages;
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toMatch(/unsafe-eval|unsafe-inline/u);
    expect(JSON.stringify(manifest)).not.toMatch(/googleapis|cdn\.|unpkg|jsdelivr/iu);
  });
});

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { QuickstartXUsage } from "./_quickstart-x-usage";
import type { QuickstartXUsage as Usage } from "~/lib/.server/quickstart-x-entitlements";

const usage: Usage = {
  window_id: 1,
  start_at: "2026-12-01T00:00:00Z",
  end_at: "2027-01-01T00:00:00Z",
  total_limit: 420,
  link_limit: 20,
  total_used: 400,
  links_used: 20,
  total_held: 3,
  links_held: 1,
  backfilled_at: "2026-12-05T00:00:00Z",
  enforcement_enabled: true,
};

describe("Quickstart X billing display", () => {
  it("shows separate usage/holds, subset language and reset", () => {
    const html = renderToStaticMarkup(
      createElement(QuickstartXUsage, { usage, unavailable: false }),
    );
    for (const text of [
      "400",
      "420",
      "20",
      "subset",
      "reserved or awaiting reconciliation",
      "2027-01-01",
      "does not automatically upgrade",
    ])
      expect(html).toContain(text);
  });
  it("distinguishes verified uncapped from unavailable and incomplete history", () => {
    const uncapped = renderToStaticMarkup(
      createElement(QuickstartXUsage, {
        usage: {
          ...usage,
          total_limit: null,
          link_limit: null,
          backfilled_at: null,
        },
        unavailable: false,
      }),
    );
    expect(uncapped).toContain("Uncapped");
    expect(uncapped).toContain("may be incomplete");
    const unknown = renderToStaticMarkup(
      createElement(QuickstartXUsage, { usage: null, unavailable: true }),
    );
    expect(unknown).toContain("could not be verified");
    expect(unknown).not.toContain("/ Uncapped");
  });
});

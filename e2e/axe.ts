import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

/**
 * axe-core over the current page, WCAG 2.x A/AA rule tags only, so a failure
 * is a real conformance defect rather than a best-practice nit. The failure
 * message lists each violation's rule id, impact and CSS targets so the
 * offending element can be found without re-running under a debugger.
 *
 * `within` limits the check to one element, such as an open menu: Radix hides
 * the page behind a modal layer, which axe would report as a fault.
 */
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

export async function expectNoAxeViolations(page: Page, within = "html") {
  const results = await new AxeBuilder({ page })
    .include(within)
    .withTags(WCAG_TAGS)
    // The TanStack Query devtools toggle exists only on the dev server.
    .exclude(".tsqd-parent-container")
    .analyze();
  const summary = results.violations.map((violation) => ({
    id: violation.id,
    impact: violation.impact,
    help: violation.help,
    targets: violation.nodes.map((node) => node.target.join(" ")),
  }));
  expect(summary, JSON.stringify(summary, null, 2)).toEqual([]);
}

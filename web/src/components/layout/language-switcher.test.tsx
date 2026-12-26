import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LanguageSwitcher } from "./language-switcher";

describe("LanguageSwitcher", () => {
  afterEach(() => {
    vi.doUnmock("@/lib/i18n/locales");
    vi.resetModules();
  });

  it("renders nothing with one enabled locale and the flag off", () => {
    const { container } = render(<LanguageSwitcher showAll={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("with the beta flag shows the current locale as plain text, others as coming soon", () => {
    render(<LanguageSwitcher showAll />);
    const nav = screen.getByRole("navigation", { name: "Language" });
    expect(within(nav).queryAllByRole("link")).toHaveLength(0);
    expect(within(nav).getByText("English")).toHaveAttribute("lang", "en");
    expect(nav.querySelector("[aria-current]")).toBeNull();
    expect(within(nav).getByText("Español (coming soon)")).toBeInTheDocument();
    expect(within(nav).getByText("简体中文 (coming soon)")).toHaveAttribute("lang", "zh-Hans");
  });

  it("links only non-current enabled locales, with lang and hreflang", async () => {
    vi.resetModules();
    vi.doMock("@/lib/i18n/locales", async (orig) => {
      const m = await orig<typeof import("@/lib/i18n/locales")>();
      const es = { ...m.LOCALES.es, enabled: true };
      return {
        ...m,
        allLocales: () => [m.LOCALES.en, es, m.LOCALES.zh],
        enabledLocales: () => [m.LOCALES.en, es],
      };
    });
    const { LanguageSwitcher: Switcher } = await import("./language-switcher");
    render(<Switcher path="/peru?unit=f" />);
    const link = screen.getByRole("link", { name: "Español" });
    expect(link).toHaveAttribute("href", "/es/peru?unit=f");
    expect(link).toHaveAttribute("lang", "es");
    expect(link).toHaveAttribute("hreflang", "es");
    expect(link.tagName).toBe("A");
    expect(screen.queryByRole("link", { name: "English" })).toBeNull();
  });
});

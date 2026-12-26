import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LanguageSwitcher } from "./language-switcher";

afterEach(() => vi.unstubAllEnvs());

describe("LanguageSwitcher", () => {
  it("renders nothing with one enabled locale and the flag off", () => {
    const { container } = render(<LanguageSwitcher />);
    expect(container).toBeEmptyDOMElement();
  });

  it("with the beta flag lists every locale, only English as a link", () => {
    render(<LanguageSwitcher showAll />);
    const nav = screen.getByRole("navigation", { name: "Language" });
    const en = within(nav).getByRole("link", { name: "English" });
    expect(en).toHaveAttribute("href", "/");
    expect(en).toHaveAttribute("lang", "en");
    expect(en).toHaveAttribute("hreflang", "en");
    expect(en).toHaveAttribute("aria-current", "true");
    expect(within(nav).getAllByRole("link")).toHaveLength(1);
    expect(within(nav).getByText("Español (coming soon)")).toBeInTheDocument();
    expect(within(nav).getByText("简体中文 (coming soon)")).toHaveAttribute("lang", "zh-Hans");
  });

  it("reads NEXT_PUBLIC_WTG_LANG_SWITCHER=1 by default", () => {
    vi.stubEnv("NEXT_PUBLIC_WTG_LANG_SWITCHER", "1");
    render(<LanguageSwitcher />);
    expect(screen.getByRole("navigation", { name: "Language" })).toBeInTheDocument();
  });

  it("keeps the current path on the English link", () => {
    render(<LanguageSwitcher showAll path="/peru/april?unit=f" />);
    expect(screen.getByRole("link", { name: "English" })).toHaveAttribute(
      "href",
      "/peru/april?unit=f",
    );
  });

  it("uses plain anchors, so it works without JS", () => {
    render(<LanguageSwitcher showAll />);
    expect(screen.getByRole("link", { name: "English" }).tagName).toBe("A");
  });
});

import { render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { CheckoutErrorNotice } from "./checkout-error-notice";

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("CheckoutErrorNotice", () => {
  it("says the checkout failed when /upgrade sent the visitor back", () => {
    window.history.replaceState(null, "", "/pricing?checkout=error");
    const { getByRole } = render(<CheckoutErrorNotice />);
    expect(getByRole("alert")).toHaveTextContent("Nothing was charged.");
  });

  it("renders nothing on an ordinary visit", () => {
    window.history.replaceState(null, "", "/pricing");
    const { queryByRole } = render(<CheckoutErrorNotice />);
    expect(queryByRole("alert")).toBeNull();
  });
});

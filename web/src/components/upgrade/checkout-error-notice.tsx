"use client";

import { useSyncExternalStore } from "react";

import { CHECKOUT_COPY } from "./copy";

/**
 * The "checkout could not be opened" notice `/upgrade` sends a visitor back to
 * `/pricing?checkout=error` for.
 *
 * Read in the browser so `/pricing` stays static. Reading `searchParams` on
 * the server made every request to the pricing page a fresh render
 * (`private, no-store`), for a parameter only that one failure path ever
 * sets. Nothing is lost for a no-JS reader: the checkout itself needs
 * Paddle.js, so a visitor who reached this failure was running JS anyway.
 * Same approach as `PaddlePaymentLink`, which reads `_ptxn` the same way.
 */
const noSubscription = () => () => {};
const readFailed = () =>
  new URLSearchParams(window.location.search).get("checkout") === "error";
/** The static HTML never shows the notice; hydration decides. */
const serverFailed = () => false;

export function CheckoutErrorNotice() {
  const failed = useSyncExternalStore(noSubscription, readFailed, serverFailed);

  if (!failed) return null;
  return (
    <div
      role="alert"
      className="mt-6 rounded-md border border-border bg-[#FCFBF8] px-4 py-3 text-[13px] leading-[1.5] text-text"
    >
      {CHECKOUT_COPY.error} Nothing was charged.
    </div>
  );
}

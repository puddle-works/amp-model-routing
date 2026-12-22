/**
 * The answer to "amp model routing", from what is stored.
 *
 * @module
 */
import type { Change } from "./change.ts";
import type { Route } from "./routing.ts";

/** One connection, as a listing keeps it. */
export interface Item {
  id: string;
  name: string;
  type: string;
  kind: string;
  on: boolean;
  /** Null while it is off. */
  paused: "no" | "yes" | "not known" | null;
  priority: number;
  warnings: string[];
  test: "accepted" | "rejected" | "not tested";
  testNote: string;
}

/** A stored listing. */
export interface Listing {
  args: { scope: string };
  items: Item[];
  routes: Route[];
  ranAt: string;
}

const minute = (at: string) => `${at.slice(0, 16).replace("T", " ")} UTC`;

/** What a change newer than the listing means for it, or null. */
export function sinceThen(
  change: Change | null,
  ranAt: string,
): string | null {
  if (!change || change.outcome === "already so" || change.at <= ranAt) {
    return null;
  }
  const when = minute(change.at);
  if (change.outcome === "done") {
    return `${change.name} was turned ${change.asked} at ${when}. This listing is from before it.`;
  }
  return change.after === null
    ? `A change to ${change.name} at ${when} was sent and its result is not known. This listing is from before it.`
    : `A change to ${change.name} at ${when} failed: ${change.note}. This listing is from before it.`;
}

/** One connection in words. */
export function line(i: Item): string {
  const state = !i.on
    ? "off"
    : i.paused === "yes"
    ? "on, paused by Amp"
    : i.paused === "not known"
    ? "on, whether it is paused couldn't be read"
    : "on";
  const test = i.test === "not tested"
    ? `credential not tested (${i.testNote})`
    : `credential ${i.test}`;
  return `- ${i.priority} ${i.name} (${i.kind}): ${state}; ${test}${
    i.warnings.length ? `; warning: ${i.warnings.join("; ")}` : ""
  }`;
}

/** The whole answer. */
export function answerText(listing: Listing, change: Change | null): string {
  const note = sinceThen(change, listing.ranAt);
  return [
    ...(note ? [note] : []),
    `Amp model routing, ${listing.args.scope} connections, read ${
      minute(listing.ranAt)
    }`,
    ...(listing.items.length
      ? listing.items.map(line)
      : [`- no ${listing.args.scope} connections`]),
    ...listing.routes.map((r) =>
      `${r.target}: ${r.text}. Amp credits: ${r.credits}.`
    ),
  ].join("\n");
}

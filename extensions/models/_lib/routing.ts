/**
 * Which connection would serve a model, by Amp's published order: the first
 * one that is on and whose mapping includes the model, personal before
 * workspace, then Amp itself.
 *
 * @module
 */
import { type Check, type Connection, nameOf } from "./connections.ts";
import { type Family, kindOf } from "./kinds.ts";

/** One model as `provider/model`, or a family of them. */
export type Target = string | Family;

/** How surely a connection serves a target. */
export type Serves = "all" | "some" | "none" | "maybe";

interface Pattern {
  out: boolean;
  text: string;
}

/** A mapping's patterns in order, or null when one has a form that isn't known. */
export function patterns(mapping: string): Pattern[] | null {
  // The comments first: a comma in one doesn't start a pattern.
  const found = mapping.split(/\r\n?|\n/)
    .flatMap((line) => line.replace(/(^|\s)#.*$/, "").split(","))
    .map((part) => part.split("->")[0].trim())
    .filter((line) => line !== "")
    .map((line) => ({
      out: line.startsWith("-"),
      text: line.replace(/^-\s*/, ""),
    }));
  return found.every((p) => p.text && !p.text.slice(1, -1).includes("*"))
    ? found
    : null;
}

function matches(pattern: string, model: string): boolean {
  const start = pattern.startsWith("*");
  const end = pattern.length > 1 && pattern.endsWith("*");
  const middle = pattern.slice(start ? 1 : 0, end ? -1 : undefined);
  if (start && end) return model.includes(middle);
  if (start) return model.endsWith(middle);
  return end ? model.startsWith(middle) : model === middle;
}

/** Whether a pattern takes in a whole family, a part of it or none of it. */
function reach(pattern: string, { prefix }: Family): "all" | "some" | "none" {
  const start = pattern.startsWith("*");
  const end = pattern.endsWith("*");
  const middle = pattern.slice(start ? 1 : 0, end ? -1 : undefined);
  if (pattern === "*") return "all";
  if (start && end) return prefix.includes(middle) ? "all" : "some";
  if (start) return "some";
  if (!end) return middle.startsWith(prefix) ? "some" : "none";
  if (prefix.startsWith(middle)) return "all";
  return middle.startsWith(prefix) ? "some" : "none";
}

/** How surely a connection serves a target, whether it is on or not. */
export function serves(c: Connection, target: Target): Serves {
  const kind = kindOf(c.type);
  const start = typeof target === "string" ? target : target.prefix;
  if (c.mapping.trim() === "") {
    if (kind.serves && start.startsWith(kind.serves.prefix)) return "all";
    if (kind.only && !kind.only.some((o) => start.startsWith(o))) return "none";
    return "maybe";
  }
  const lines = patterns(c.mapping);
  // Only exclusions, or only comments: what they start from isn't known.
  if (!lines || !lines.some((p) => !p.out)) return "maybe";
  if (typeof target === "string") {
    const last = lines.findLast((p) => matches(p.text, target));
    return last && !last.out ? "all" : "none";
  }
  let state: Serves = "none";
  for (const p of lines) {
    const part = reach(p.text, target);
    if (part === "all") state = p.out ? "none" : "all";
    else if (part === "some") {
      if (p.out && state === "all") state = "some";
      if (!p.out && state === "none") state = "some";
    }
  }
  return state;
}

/** Where the walk through the connections ends. */
export interface Walk {
  end:
    | "served"
    | "paused"
    | "pause not known"
    | "can't tell"
    | "amp";
  /** The connection it ends on; none for Amp itself. */
  by?: Connection;
  /** With "can't tell": the first after it that surely serves the target. */
  sure?: Connection;
  /** Those ahead of the end that serve only some of a family. */
  some: Connection[];
}

/** The connections that are on, in Amp's order. */
const inOrder = (all: Connection[]): Connection[] =>
  (["personal", "workspace"] as const).flatMap((scope) =>
    all.filter((c) => c.scope === scope && c.on)
      .toSorted((a, b) => a.priority - b.priority)
  );

/** Walk the connections in Amp's order for one target. */
export function walk(all: Connection[], target: Target): Walk {
  const order = inOrder(all);
  const some: Connection[] = [];
  for (const [i, c] of order.entries()) {
    const how = serves(c, target);
    if (how === "none") continue;
    if (how === "some") {
      some.push(c);
      continue;
    }
    if (how === "maybe") {
      const sure = order.slice(i + 1).find((o) => serves(o, target) === "all");
      return { end: "can't tell", by: c, sure, some };
    }
    if (c.pause === "no") return { end: "served", by: c, some };
    if (c.pause === "not known") return { end: "pause not known", by: c, some };
    // Amp moves on from a paused subscription only to another of its type.
    for (const o of order.slice(i + 1)) {
      if (o.type !== c.type || o.scope !== c.scope) continue;
      const next = serves(o, target);
      if (next === "none") continue;
      if (next === "some") some.push(o);
      else if (next === "maybe") return { end: "can't tell", by: o, some };
      else if (o.pause === "no") return { end: "served", by: o, some };
      else if (o.pause === "not known") {
        return { end: "pause not known", by: o, some };
      }
    }
    return { end: "paused", by: c, some };
  }
  return { end: "amp", some };
}

/** Which subscription takes the models of one that is passed over: itself, or when it is paused the next of its type, if that surely serves them. */
function takesOver(all: Connection[], c: Connection, target: Target) {
  if (c.pause !== "yes") return c;
  const order = inOrder(all);
  const next = order.slice(order.indexOf(c) + 1).find((o) =>
    o.scope === c.scope && o.type === c.type && o.pause !== "yes" &&
    serves(o, target) !== "none"
  );
  return next && serves(next, target) === "all" ? next : c;
}

/** The answer for one target, as it is stored. */
export interface Route {
  target: string;
  answer: Walk["end"];
  connection: string | null;
  text: string;
  credits: string;
}

/** Put a walk into words. `checks` holds this run's credential checks by id. */
export function route(
  all: Connection[],
  target: Target,
  checks: Map<string, Check>,
): Route {
  const { end, by, sure, some } = walk(all, target);
  const name = by ? nameOf(by) : "";
  const full = (c: Connection) =>
    `${nameOf(c)} (${kindOf(c.type).label}, ${c.scope})`;
  const said = by && checks.get(by.id)?.result;
  const credential = said === "accepted"
    ? ""
    : said === "rejected"
    ? ", but its credential was rejected"
    : ", its credential wasn't tested";
  const text = {
    "served": () => `${full(by!)}${credential}`,
    "paused": () =>
      `none now: ${name} is paused at its usage limit, so threads stop there`,
    "pause not known": () =>
      `${
        full(by!)
      }, unless Amp has paused it, which couldn't be read${credential}`,
    "can't tell": () =>
      `can't be told: ${name} comes first and might serve ${
        typeof target === "string" ? "it" : "them"
      }${sure ? `; after it, ${nameOf(sure)} does` : ""}`,
    "amp": () => "no connection; Amp itself",
  }[end]();
  const ofSubscription = {
    "no":
      "not on its own; Amp offers credits when the subscription reaches its limit",
    "yes":
      "yes, if you choose them: threads stop at the limit now, and Amp offers credits",
    "not known": "can't be told: if it is paused, Amp offers credits now",
  };
  const credits = {
    "served": () =>
      kindOf(by!.type).subscription
        ? ofSubscription.no
        : "no, not while it is on",
    "paused": () => ofSubscription.yes,
    "pause not known": () => ofSubscription["not known"],
    "can't tell": () => "can't be told",
    "amp": () =>
      "yes, unless the workspace blocks Amp-billed inference, which can't be read here",
  }[end]();
  return {
    target: typeof target === "string" ? target : target.label,
    answer: end,
    connection: by ? name : null,
    text: some.length
      ? `${text}. Some of them may go to ${some.map(nameOf).join(", ")} instead`
      : text,
    credits: [
      credits,
      ...some.filter((c) => kindOf(c.type).subscription).flatMap((c) => {
        const taker = takesOver(all, c, target);
        // Said already when it is the one the walk ends on.
        return taker.id === by?.id
          ? []
          : `for those that may go to ${nameOf(c)}: ${
            ofSubscription[taker.pause]
          }`;
      }),
    ].join("; "),
  };
}

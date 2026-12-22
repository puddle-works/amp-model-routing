/**
 * Turning one connection on or off: checked first, sent once, read back, and
 * never tried again or undone.
 *
 * @module
 */
import type { Amp } from "./amp_cli.ts";
import {
  type Check,
  check,
  type Connection,
  nameOf,
  readAll,
  readList,
} from "./connections.ts";
import { CLAUDE, type Family, kindOf, OPENAI } from "./kinds.ts";
import { patterns, type Target, walk } from "./routing.ts";

/** One change, as it is stored. */
export interface Change {
  /** When it was sent, or found to be so already. */
  at: string;
  id: string;
  name: string;
  asked: "on" | "off";
  before: "on" | "off";
  /** What the read-back showed; null when there is none. */
  after: "on" | "off" | null;
  outcome: "sent" | "done" | "already so" | "failed";
  note: string;
}

/** What the change needs from the method that runs it. */
export interface Tools {
  amp: Amp;
  now: () => Date;
  wait: (ms: number) => Promise<void>;
  store: (change: Change) => Promise<void>;
  /** Stops anything before the change is sent. Nothing stops the read-back. */
  signal?: AbortSignal;
}

/**
 * How long to wait between storing a change and sending it. swamp keeps a
 * record for good only a little after it is written, so a workflow run killed
 * outright before that would leave no trace of what it sent. When the method is
 * run directly, swamp keeps nothing until it ends, and no wait helps.
 */
export const KEEP_MS = 3000;

const onOff = (on: boolean) => on ? "on" as const : "off" as const;

/** The one personal connection an input names, by its id or its exact name. */
export function find(all: Connection[], wanted: string): Connection {
  const named = (scope: string) =>
    all.filter((c) =>
      c.scope === scope &&
      (c.id === wanted.toLowerCase() || c.name === wanted)
    );
  const found = named("personal");
  if (found.length === 1) return found[0];
  if (found.length > 1) {
    throw new Error(
      "Several personal connections have that name. Nothing was changed. Name it by its id.",
    );
  }
  throw new Error(
    named("workspace").length
      ? "That is a workspace connection. The amp CLI only switches personal ones. Nothing was changed."
      : "No personal connection has that id or exact name. Nothing was changed.",
  );
}

/** What a connection serves, as targets to walk, or null when that can't be told. */
function targetsOf(c: Connection): Target[] | null {
  if (c.mapping.trim() === "") {
    const { serves } = kindOf(c.type);
    return serves ? [serves] : null;
  }
  const taken = patterns(c.mapping)?.filter((p) => !p.out);
  if (!taken?.length) return null;
  const targets: Target[] = [];
  for (const { text } of taken) {
    if (!text.includes("*")) targets.push(text);
    else {
      const family: Family | undefined = {
        "anthropic/*": CLAUDE,
        "anthropic/claude-*": CLAUDE,
        "openai/*": OPENAI,
      }[text];
      if (!family) return null;
      targets.push(family);
    }
  }
  return targets;
}

/** Why turning a connection off could leave its models to Amp credits, or null when others surely take over. */
async function gap(
  all: Connection[],
  c: Connection,
  amp: Amp,
  signal?: AbortSignal,
): Promise<string | null> {
  const targets = targetsOf(c);
  if (!targets) return "it can't be told what it serves";
  const rest = all.map((o) => o.id === c.id ? { ...o, on: false } : o);
  const checks = new Map<string, Check>();
  for (const target of targets) {
    const what = typeof target === "string" ? target : target.label;
    const { end, by, some } = walk(rest, target);
    if (end === "amp") return `no other connection serves ${what}`;
    if (end === "paused") {
      return `${nameOf(by!)} would come next for ${what} and is paused`;
    }
    if (end !== "served") {
      return `${
        nameOf(by!)
      } would come next for ${what}, and whether it would serve ${
        typeof target === "string" ? "it" : "them"
      } can't be told`;
    }
    for (const next of [...some, by!]) {
      if (next.pause !== "no") {
        return `${
          nameOf(next)
        } would take some of ${what} and is paused or may be`;
      }
      const found = checks.get(next.id) ?? await check(amp, next, signal);
      checks.set(next.id, found);
      if (found.result !== "accepted") {
        return `${
          nameOf(next)
        } would take over ${what}, and its credential was ${found.result}`;
      }
    }
  }
  return null;
}

/** What the read-back shows that wasn't asked for. */
function differences(
  before: Connection[],
  after: Connection[],
  c: Connection,
  asked: boolean,
): string[] {
  const found: string[] = [];
  const now = after.find((o) => o.id === c.id);
  if (!now) found.push("it is no longer in the list");
  else if (now.on !== asked) found.push(`it is still ${onOff(now.on)}`);
  for (const o of before) {
    if (o.id === c.id) continue;
    const then = after.find((a) => a.id === o.id);
    if (!then) found.push(`${nameOf(o)} is no longer in the list`);
    else if (then.on !== o.on) {
      found.push(
        `${nameOf(o)} was turned ${
          onOff(then.on)
        } too; to turn it back, run: amp config model-providers ${
          o.on ? "activate" : "deactivate --yes"
        } ${o.id}`,
      );
    } else if (then.priority !== o.priority) {
      found.push(
        `${nameOf(o)} moved from priority ${o.priority} to ${then.priority}`,
      );
    }
  }
  for (const a of after) {
    if (!before.some((o) => o.id === a.id)) found.push(`${nameOf(a)} is new`);
  }
  if (now && now.priority !== c.priority) {
    found.push(`its priority moved from ${c.priority} to ${now.priority}`);
  }
  return found;
}

/** The change, and the connections after it when they could be read. */
export interface Changed {
  change: Change;
  after: Connection[] | null;
}

/** Turn one personal connection on or off. Throws, having changed nothing, when a check refuses it. */
export async function turn(
  wanted: string,
  asked: "on" | "off",
  allowCredits: boolean,
  { amp, now, wait, store, signal }: Tools,
): Promise<Changed> {
  const all = await readAll(amp, signal);
  const c = find(all, wanted);
  const change: Change = {
    at: now().toISOString(),
    id: c.id,
    name: nameOf(c),
    asked,
    before: onOff(c.on),
    after: onOff(c.on),
    outcome: "already so",
    note: "",
  };
  if (c.on === (asked === "on")) {
    await store(change);
    return { change, after: all };
  }
  if (asked === "on") {
    const other = all.find((o) =>
      o.scope === "personal" && o.on && o.type === c.type
    );
    if (other && !kindOf(c.type).together) {
      throw new Error(
        `${
          nameOf(other)
        } is on, and Amp may turn it off when another of its type is turned on. Nothing was changed.`,
      );
    }
  } else if (!allowCredits) {
    const why = await gap(all, c, amp, signal);
    if (why) {
      throw new Error(
        `Turning ${
          nameOf(c)
        } off could leave its models to Amp credits: ${why}. Nothing was changed. Run it again with allowCredits to do it anyway.`,
      );
    }
  }
  signal?.throwIfAborted();
  Object.assign(change, {
    at: now().toISOString(),
    after: null,
    outcome: "sent",
    note: "sent, its result is not known",
  });
  // Stored first, so that a run that dies from here on leaves a trace.
  await store({ ...change });
  await wait(KEEP_MS);
  if (signal?.aborted) {
    await store({
      ...change,
      after: change.before,
      outcome: "failed",
      note: "cancelled before it was sent",
    });
    signal.throwIfAborted();
  }

  // Once, and whatever amp says of it, what counts is the read-back.
  await amp({ do: "turn", id: c.id, state: asked }).catch(() => undefined);
  const back = await readList(amp, "personal").catch(() => null);
  if (!back) {
    Object.assign(change, {
      outcome: "failed",
      note: "the connections couldn't be read back, so its state is not known",
    });
  } else {
    const personal = all.filter((o) => o.scope === "personal");
    const wrong = differences(personal, back, c, asked === "on");
    const it = back.find((o) => o.id === c.id);
    Object.assign(change, {
      after: it ? onOff(it.on) : null,
      outcome: wrong.length ? "failed" : "done",
      note: wrong.join("; "),
    });
  }
  await store({ ...change });
  const after = back && await readAll(amp).catch(() => null);
  return { change, after };
}

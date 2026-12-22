/**
 * Reading Amp's connections: the two lists, the pauses that only `amp usage`
 * shows, the warnings and the credential checks.
 *
 * @module
 */
import {
  type Amp,
  type Done,
  isId,
  realAmp,
  type Scope,
  whyNot,
} from "./amp_cli.ts";
import { kindOf, typesOfUsage, USAGE_LABELS } from "./kinds.ts";

/** One connection, with only what this extension uses of it. */
export interface Connection {
  scope: Scope;
  id: string;
  name: string;
  type: string;
  on: boolean;
  priority: number;
  hasWarnings: boolean;
  /** The model mapping, or empty for the type's default. Never stored. */
  mapping: string;
  pause: "no" | "yes" | "not known";
}

/** One credential check. */
export interface Check {
  result: "accepted" | "rejected" | "not tested";
  why: string;
}

/** Anything as long and as mixed as a key. A name may look like that, so names keep it. */
const MIXED =
  /\b(?=\w*[A-Za-z])(?=\w*\d)\w{20,}|(?<![\w-])(?=[\w-]*[a-z])(?=[\w-]*[A-Z])(?=[\w-]*\d)[\w-]{20,}/g;

/** Text on one line, without control characters, addresses or keys of a known form; `mixed` also hides anything else that may be a key. */
export function clean(text: string, limit = 200, mixed = false): string {
  const known = text.replace(/\s+/g, " ")
    // deno-lint-ignore no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .replace(/[\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, "")
    .replace(/[^\s@<>"',;:()]+@[^\s@<>"',;:()]+\.[^\s@<>"',;:()]+/g, "(hidden)")
    .replace(/\b(sk|pk|xai|gsk)[-_][A-Za-z0-9_-]{12,}/gi, "(hidden)")
    // Words a name may start with, so only with a digit after them.
    .replace(
      /\b(key|token)[-_](?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{12,}/gi,
      "(hidden)",
    );
  const line = (mixed ? known.replace(MIXED, "(hidden)") : known).trim();
  const letters = [...line];
  return letters.length <= limit
    ? line
    : `${letters.slice(0, limit - 1).join("")}…`;
}

/** How a connection is named in what is stored and said. */
export const nameOf = (c: { name: string; type: string }): string =>
  clean(c.name, 80) || `unnamed ${kindOf(c.type).label}`;

/** The connections in one list, or null when it isn't in the form this version reads. */
export function parseList(text: string, scope: Scope): Connection[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const found: Connection[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) return null;
    const { id, name, type, active, priority, hasWarnings, config } = entry;
    const mapping = config?.modelMapping ?? "";
    if (
      typeof id !== "string" || !isId(id) || typeof type !== "string" ||
      typeof active !== "boolean" || typeof priority !== "number" ||
      typeof mapping !== "string"
    ) return null;
    found.push({
      scope,
      id,
      name: typeof name === "string" ? name : "",
      type: clean(type, 60),
      on: active,
      priority,
      // Missing means it can't be told, so it is looked up.
      hasWarnings: hasWarnings !== false,
      mapping,
      pause: "not known",
    });
  }
  if (new Set(found.map((c) => c.id)).size !== found.length) return null;
  return found.sort((a, b) => a.priority - b.priority);
}

/** One scope's list. Throws, in our words, when it can't be read. */
export async function readList(
  amp: Amp,
  scope: Scope,
  signal?: AbortSignal,
): Promise<Connection[]> {
  const done = await amp({ do: "list", scope }, signal);
  const list = done.failure === null && done.code === 0
    ? parseList(done.stdout, scope)
    : null;
  if (!list) {
    throw new Error(
      `The ${scope} connections couldn't be read: ${whyNot(done)}.`,
    );
  }
  return list;
}

/** The parts of a usage line whose meaning is known, apart from a pause. */
const LIMIT =
  /^[\w.-]+(?: [\w.-]+)* limit (\d+(?:\.\d+)?)% remaining(?:, resets in (?:(?:and )?(?:\d+|(?:less than )?an?) (?:second|minute|hour|day|week)s? ?)+(?:\([\dTZ:.+-]+\))?)?(?:, last seen [\w ]+ ago)?$/i;
const SEEN = /^last seen [\w ]+ ago(?: while Amp used it)?$/i;

/** What a usage line says of a pause. A part whose wording isn't known makes it not known. */
function pauseIn(text: string): Connection["pause"] {
  if (/\bpaused by Amp\b/i.test(text)) return "yes";
  if (/paus|suspend|held|hold|stop|block|disabl/i.test(text)) {
    return "not known";
  }
  const parts = text.replace(/ - https:\/\/\S+$/, "").split(";")
    .map((part) => part.trim());
  const limits = parts.flatMap((part) => LIMIT.exec(part)?.[1] ?? []);
  const known = parts.every((part) => LIMIT.test(part) || SEEN.test(part));
  // With nothing left but no pause yet, the next request may bring one.
  return known && limits.length > 0 && limits.every((left) => Number(left) > 0)
    ? "no"
    : "not known";
}

/** The connections with their pauses, from what `amp usage` printed, or null when it gave nothing. */
export function withPauses(
  connections: Connection[],
  usage: string | null,
): Connection[] {
  const lines = (usage ?? "").split("\n").flatMap((line) => {
    const m = /^\s*(?:[-*] )?\*\*(.+?):\*\*\s*(.*)$/.exec(line);
    const label = m &&
      USAGE_LABELS.toSorted((a, b) => b.length - a.length).find((l) =>
        m[1] === l || m[1].startsWith(`${l} "`)
      );
    if (!m || !label) return [];
    const quoted = m[1].slice(label.length).trim();
    return [{
      types: typesOfUsage(label),
      name: quoted ? quoted.replace(/^"|"$/g, "") : null,
      pause: pauseIn(m[2]),
    }];
  });
  /** The line that is surely this connection's. */
  const lineOf = (c: Connection) => {
    const own = lines.filter((l) => l.types.includes(c.type));
    const same = connections.filter((o) =>
      own.some((l) => l.types.includes(o.type))
    );
    const named = own.filter((l) => l.name !== null && l.name === c.name);
    if (named.length > 0) {
      return named.length === 1 &&
          same.filter((o) => o.name === c.name).length === 1
        ? named[0]
        : undefined;
    }
    const unnamed = own.filter((l) => l.name === null);
    const left = same.filter((o) => !own.some((l) => l.name === o.name));
    return unnamed.length === 1 && left.length === 1 ? unnamed[0] : undefined;
  };
  return connections.map((c) => ({
    ...c,
    pause: kindOf(c.type).subscription ? lineOf(c)?.pause ?? "not known" : "no",
  }));
}

/** Both lists, personal first, with the pauses. */
export async function readAll(
  amp: Amp = realAmp,
  signal?: AbortSignal,
): Promise<Connection[]> {
  const [personal, workspace, usage] = await Promise.all([
    readList(amp, "personal", signal),
    readList(amp, "workspace", signal),
    amp({ do: "usage" }, signal),
  ]);
  const printed = usage.failure === null && usage.code === 0
    ? usage.stdout
    : null;
  return withPauses([...personal, ...workspace], printed);
}

/** What Amp warns about for one connection. */
export async function readWarnings(
  amp: Amp,
  c: Connection,
  signal?: AbortSignal,
): Promise<string[]> {
  if (!c.hasWarnings) return [];
  const unread = ["Amp has a warning that couldn't be read"];
  const done = await amp({ do: "show", scope: c.scope, id: c.id }, signal);
  if (done.failure !== null || done.code !== 0) return unread;
  try {
    const { warnings } = JSON.parse(done.stdout);
    if (!Array.isArray(warnings)) return unread;
    const found = warnings.slice(0, 10).map((w) => {
      const text = typeof w === "string"
        ? w
        : w?.text ?? w?.message ?? w?.title;
      return (typeof text === "string" && clean(text, 200, true)) || unread[0];
    });
    const more = warnings.length - found.length;
    return more > 0 ? [...found, `and ${more} more`] : found;
  } catch {
    return unread;
  }
}

/** What a finished check says. Amp's reply is only looked at here. */
export function readCheck(done: Done, scope: Scope): Check {
  const not = (why: string): Check => ({ result: "not tested", why });
  if (done.failure !== null) return not(whyNot(done));
  const text = `${done.stdout}\n${done.stderr}`;
  if (done.code === 0) {
    return /^\s*Success\b/.test(done.stdout)
      ? { result: "accepted", why: "" }
      : not(whyNot(done));
  }
  const status = /^HTTP (\d{3})\b/m.exec(text)?.[1];
  if (status === "401" || status === "403") {
    return { result: "rejected", why: "" };
  }
  if (status) return not(`the provider answered with HTTP ${status}`);
  return not(
    scope === "workspace"
      ? "the amp CLI tests personal connections only"
      : whyNot(done),
  );
}

/** Ask Amp to check one connection's credential, unless that could call a model. */
export async function check(
  amp: Amp,
  c: Connection,
  signal?: AbortSignal,
): Promise<Check> {
  const { noTest } = kindOf(c.type);
  if (noTest) return { result: "not tested", why: noTest };
  return readCheck(await amp({ do: "test", id: c.id }, signal), c.scope);
}

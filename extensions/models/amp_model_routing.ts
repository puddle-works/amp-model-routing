/**
 * @puddleworks/amp-model-routing — Check and switch Amp model-provider connections
 *
 * List Amp's model-provider connections, test whether each provider accepts
 * its credential, and say which connection would serve a named model and
 * whether Amp credits could be used; and, only when a run names one
 * connection and on or off, make that one change and read it back, without
 * calling a model.
 *
 * Output: One stored, dated listing per run: each connection in the scope
 * with its name, type, on or off, whether Amp has paused it, priority,
 * warnings and test result (accepted, rejected, or not tested with why);
 * which connection would serve Claude models and the named model, or that it
 * can't be told and why; and whether Amp credits could be used for them.
 * When a connection and state were given, also one stored change record: the
 * time, the connection, before and after, and done, already so or failed. A
 * change is sent once, never retried, and fails when the read-back doesn't
 * show it or shows another connection changed. No credential, account
 * address or provider reply is shown or stored. Asked for the routing, it
 * answers from the latest listing, and says so when there is none.
 *
 * Out of scope:
 * - Changing the setting that blocks Amp-billed inference
 * - Adding, deleting or editing credentials
 * - Switching automatically by pacing (see #564 for the readings)
 *
 * `run` makes the one change its inputs name, if any, then lists, tests and
 * works out the routing. `latest` answers "amp model routing" from what is
 * stored. The rules are in `_lib/`: `routing.ts` for who serves a model,
 * `change.ts` for switching, `kinds.ts` for what is known of each type.
 *
 * @module
 */
import { z } from "npm:zod@4";
import { type Amp, realAmp, type Scope } from "./_lib/amp_cli.ts";
import { answerText, type Item } from "./_lib/answer.ts";
import { type Change, turn } from "./_lib/change.ts";
import {
  type Check,
  check,
  clean,
  type Connection,
  nameOf,
  readAll,
  readWarnings,
} from "./_lib/connections.ts";
import { CLAUDE, kindOf } from "./_lib/kinds.ts";
import { type Route, route } from "./_lib/routing.ts";

/** Settings fixed once per model instance by the builder, not the person running it. */
export const GlobalArgsSchema = z.object({});
/** The settings, as the run method receives them. */
export type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

/** Arguments for `run` — one per specification input. */
export const RunArgsSchema = z.object({
  scope: z.string().default("personal").describe(
    "Which connections to list and test: personal or workspace. Both are always read to say which one serves a model.",
  ),
  model: z.string().default("").describe(
    "A model to look up as well, as provider/model, such as anthropic/claude-example. The answer for Claude models is always given.",
  ),
  test: z.boolean().default(true).describe(
    "Ask Amp to check each connection's credential with its provider. A connection whose check would call a model is not tested, and the entry says so.",
  ),
  connection: z.string().default("").describe(
    "The one personal connection to change, by its id or its exact name. Needs state.",
  ),
  state: z.string().default("").describe(
    "on or off, for that connection. Needs connection. With neither, nothing changes.",
  ),
  allowCredits: z.boolean().default(false).describe(
    "Go on with turning a connection off although no other connection is known to serve its models, so that Amp may use credits for them. Without it, that change is refused.",
  ),
});
/** The inputs of one run. */
export type RunArgs = z.infer<typeof RunArgsSchema>;

/** One connection in a listing. */
export const ItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  kind: z.string(),
  on: z.boolean(),
  paused: z.enum(["no", "yes", "not known"]).nullable(),
  priority: z.number(),
  warnings: z.array(z.string()),
  test: z.enum(["accepted", "rejected", "not tested"]),
  testNote: z.string(),
});

/** Which connection would serve one model, or every Claude model. */
export const RouteSchema = z.object({
  target: z.string(),
  answer: z.enum(["served", "paused", "pause not known", "can't tell", "amp"]),
  connection: z.string().nullable(),
  text: z.string(),
  credits: z.string(),
});

/** One stored, dated listing. */
export const ResultSchema = z.object({
  args: RunArgsSchema,
  items: z.array(ItemSchema),
  routes: z.array(RouteSchema),
  ranAt: z.iso.datetime(),
});
/** One run's result, as written to the result resource. */
export type Result = z.infer<typeof ResultSchema>;

/** One change that was asked for. */
export const ChangeSchema = z.object({
  at: z.iso.datetime(),
  id: z.string(),
  name: z.string(),
  asked: z.enum(["on", "off"]),
  before: z.enum(["on", "off"]),
  after: z.enum(["on", "off"]).nullable(),
  outcome: z.enum(["sent", "done", "already so", "failed"]),
  note: z.string(),
});

/** What `latest` says: one item with the text, or none without a listing. */
export const AnswerSchema = z.object({
  items: z.array(z.object({ text: z.string() })),
  askedAt: z.iso.datetime(),
});

/** Arguments for `latest`: none. */
export const LatestArgsSchema = z.object({});

const MODEL = /^[a-z0-9][a-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._:/-]*$/;

/** The inputs, checked before anything runs. */
function checked(args: RunArgs): {
  scope: Scope;
  change: { connection: string; state: "on" | "off" } | null;
} {
  const { scope, model, connection, state } = args;
  if (scope !== "personal" && scope !== "workspace") {
    throw new Error("scope must be personal or workspace.");
  }
  if (model !== "" && !MODEL.test(model)) {
    throw new Error(
      "model must be provider/model, such as anthropic/claude-example.",
    );
  }
  if ((connection === "") !== (state === "")) {
    throw new Error(
      "A change needs both connection and state. Nothing was changed.",
    );
  }
  if (state === "") return { scope, change: null };
  if (state !== "on" && state !== "off") {
    throw new Error("state must be on or off. Nothing was changed.");
  }
  return { scope, change: { connection, state } };
}

/** A listing's entry and its routing, from connections already read. */
function listing(
  all: Connection[],
  args: RunArgs,
  checks: Map<string, Check>,
  warnings: Map<string, string[]>,
  untested: string,
): Found {
  return {
    items: all.filter((c) => c.scope === args.scope).map((c): Item => {
      const found = checks.get(c.id);
      return {
        id: c.id,
        name: nameOf(c),
        type: c.type,
        kind: kindOf(c.type).label,
        on: c.on,
        paused: c.on ? c.pause : null,
        priority: c.priority,
        warnings: warnings.get(c.id) ?? [],
        test: found?.result ?? "not tested",
        testNote: found ? found.why : untested,
      };
    }),
    routes: [CLAUDE, ...(args.model ? [args.model] : [])].map((target) =>
      route(all, target, checks)
    ),
  };
}

/** What one reading found. */
export interface Found {
  items: Item[];
  routes: Route[];
}

/** Read both scopes, look up warnings, test the credentials in the scope and work out the routing. Changes nothing. */
export async function run(
  args: RunArgs,
  _settings: GlobalArgs,
  signal?: AbortSignal,
): Promise<Found[]> {
  checked(args);
  const { amp } = behaviour;
  const all = await readAll(amp, signal);
  const checks = new Map<string, Check>();
  const warnings = new Map<string, string[]>();
  for (const c of all.filter((c) => c.scope === args.scope)) {
    signal?.throwIfAborted();
    warnings.set(c.id, await readWarnings(amp, c, signal));
    if (args.test) checks.set(c.id, await check(amp, c, signal));
  }
  return [listing(all, args, checks, warnings, "not asked for")];
}

/** What the methods call. Tests swap these for a stand-in amp and a fixed clock. */
export const behaviour: {
  run: typeof run;
  amp: Amp;
  now: () => Date;
  wait: (ms: number) => Promise<void>;
} = {
  run,
  amp: realAmp,
  now: () => new Date(),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

interface MethodContext {
  globalArgs: GlobalArgs;
  signal?: AbortSignal;
  logger?: { info(message: string, values?: Record<string, unknown>): void };
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
  readResource?: (name: string) => Promise<Record<string, unknown> | null>;
}

/** The `@puddleworks/amp-model-routing` model: `run` lists and, only when asked, switches one connection; `latest` answers from what is stored. */
export const model = {
  type: "@puddleworks/amp-model-routing",
  version: "2026.12.22.1",
  globalArguments: GlobalArgsSchema,
  resources: {
    result: {
      description:
        "One dated listing per run: each connection in the scope with its type, on or off, whether Amp has paused it, priority, warnings and test result, which connection would serve Claude models and the named model, and whether Amp credits could be used.",
      schema: ResultSchema,
      lifetime: "infinite" as const,
      garbageCollection: 20,
    },
    change: {
      description:
        "One record per change asked for: the time, the connection, before and after, and whether it was done, already so or failed.",
      schema: ChangeSchema,
      lifetime: "infinite" as const,
      garbageCollection: "365d" as const,
    },
    answer: {
      description: 'The latest answer to "amp model routing".',
      schema: AnswerSchema,
      lifetime: "infinite" as const,
      garbageCollection: 5,
    },
  },
  methods: {
    run: {
      description:
        "List Amp's model-provider connections, test their credentials and say which would serve Claude models and a named model. Only with both connection and state: first turn that one connection on or off, once, and read it back.",
      arguments: RunArgsSchema,
      execute: async (args: RunArgs, context: MethodContext) => {
        const { change } = checked(args);
        let done = "";
        // One for each name: swamp refuses a run that hands back a name twice.
        const handles = new Map<string, { name: string }>();
        const store = async (found: Found) => {
          const result: Result = {
            args: { ...args, connection: clean(args.connection, 80) },
            ...found,
            ranAt: behaviour.now().toISOString(),
          };
          handles.set(
            "result",
            await context.writeResource("result", "result", result),
          );
        };
        if (change) {
          const { change: made, after } = await turn(
            change.connection,
            change.state,
            args.allowCredits,
            {
              amp: behaviour.amp,
              now: behaviour.now,
              wait: behaviour.wait,
              signal: context.signal,
              store: async (record: Change) => {
                handles.set(
                  "change",
                  await context.writeResource("change", "change", {
                    ...record,
                  }),
                );
              },
            },
          );
          // Before anything else can go wrong, so the latest listing is never the old one.
          if (after) {
            await store(
              listing(
                after,
                args,
                new Map(),
                new Map(),
                "not yet, a change came first",
              ),
            );
          }
          if (made.outcome === "failed") {
            throw new Error(
              `Turning ${made.name} ${made.asked} failed: ${made.note}. It was sent once and is not tried again.`,
            );
          }
          if (made.outcome === "done") {
            done = `${made.name} was turned ${made.asked}`;
          }
          context.logger?.info("{name}: {outcome}, now {after}", {
            name: made.name,
            outcome: made.outcome,
            after: made.after,
          });
        }
        const [found] = await behaviour.run(
          args,
          context.globalArgs,
          ...(context.signal ? [context.signal] : []),
        ).then((listings) => {
          // What a cancelled run found is not a listing.
          context.signal?.throwIfAborted();
          return listings;
        }).catch((error) => {
          if (!done) throw error;
          throw new Error(
            `${done} and read back, but the listing after it failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        });
        await store(found ?? { items: [], routes: [] });
        context.logger?.info("Stored a listing of {count} connections", {
          count: found?.items.length ?? 0,
        });
        return { dataHandles: [...handles.values()] };
      },
    },
    latest: {
      description:
        "Read-only: answer from the latest stored listing, or with no items when there is none. Starts no program. The recipe calls this.",
      arguments: LatestArgsSchema,
      execute: async (
        _args: Record<string, never>,
        context: MethodContext,
      ) => {
        const read = async (name: string) =>
          (await context.readResource?.(name)) ?? null;
        const stored = await read("result");
        const change = await read("change");
        const items = stored
          ? [{
            text: answerText(
              ResultSchema.parse(stored),
              change && ChangeSchema.parse(change),
            ),
          }]
          : [];
        const handle = await context.writeResource("answer", "answer", {
          items,
          askedAt: behaviour.now().toISOString(),
        });
        context.logger?.info(
          stored ? "Answered from the latest listing" : "No listing yet",
        );
        return { dataHandles: [handle] };
      },
    },
  },
};

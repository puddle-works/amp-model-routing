/**
 * A stand-in for the amp CLI and for swamp's storage, for the tests. It keeps
 * its own connections and remembers every question. All names are invented.
 *
 * @module
 */
import {
  behaviour,
  model,
  type RunArgs,
  RunArgsSchema,
} from "../amp_model_routing.ts";
import type { Ask, Done } from "./amp_cli.ts";

/** One invented connection as Amp's JSON gives it. */
export interface Raw {
  id: string;
  name: string;
  type: string;
  active: boolean;
  priority: number;
  hasWarnings?: boolean;
  config?: Record<string, unknown>;
  [more: string]: unknown;
}

/** An invented id. */
export const id = (n: number): string =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** A connection, on unless told otherwise. */
export const conn = (
  n: number,
  name: string,
  type: string,
  more: Partial<Raw> = {},
): Raw => ({
  id: id(n),
  name,
  type: `model_provider_${type}`,
  active: true,
  priority: n,
  hasWarnings: false,
  config: {},
  ...more,
});

export const ok = (stdout: string): Done => ({
  code: 0,
  stdout,
  stderr: "",
  failure: null,
});
export const bad = (stderr: string, code = 1): Done => ({
  code,
  stdout: "",
  stderr,
  failure: null,
});
export const hung: Done = {
  code: -1,
  stdout: "",
  stderr: "",
  failure: "timeout",
};
export const ACCEPTED = ok("Success: accepted\nGET /v1/models\n\nHTTP 200\n");
export const REJECTED = bad("Error: refused\nGET /v1/models\n\nHTTP 401\n");
export const FINE = "weekly limit 60% remaining, resets in 2 days";
export const PAUSED =
  "weekly limit 0% remaining, resets in 14 hours; paused by Amp after reaching a usage limit, resumes in 14 hours";

/** A stand-in amp with its storage. */
export class World {
  personal: Raw[];
  workspace: Raw[];
  usage: string[] = [];
  asks: Ask[] = [];
  tests: Record<string, Done> = {};
  /** Answers a question itself, before anything else happens; undefined leaves it. */
  first: (ask: Ask) => Done | undefined = () => undefined;
  /** Does what turning a connection on or off does. */
  onTurn: (ask: Ask & { do: "turn" }) => Done = (ask) => {
    this.set(ask.id, ask.state === "on");
    return ok("done");
  };
  /** Sees each wait, which takes no time here. */
  onWait: (ms: number) => void = () => {};
  writes: { spec: string; data: Record<string, unknown> }[] = [];
  logs: string[] = [];
  stored: Record<string, Record<string, unknown>> = {};
  clock = Date.parse("2026-12-01T10:00:00.000Z");
  signal?: AbortSignal;

  constructor(personal: Raw[], workspace: Raw[] = []) {
    this.personal = personal;
    this.workspace = workspace;
    this.usage = personal.filter((c) => c.type.endsWith("claude_sub"))
      .map((c) => `**Claude Subscription "${c.name}":** ${FINE}`);
  }

  set(id: string, active: boolean): void {
    this.personal = this.personal.map((c) =>
      c.id === id ? { ...c, active } : c
    );
  }

  /** Every question that would change something. */
  get turns(): Ask[] {
    return this.asks.filter((a) => a.do === "turn");
  }

  answer(ask: Ask): Done {
    this.asks.push(ask);
    const early = this.first(ask);
    if (early) return early;
    switch (ask.do) {
      case "list":
        return ok(JSON.stringify(this[ask.scope]));
      case "usage":
        return ok(["Signed in as someone", ...this.usage].join("\n"));
      case "show": {
        const c = [...this.personal, ...this.workspace]
          .find((c) => c.id === ask.id);
        return ok(JSON.stringify({ ...c, warnings: c?.warnings ?? [] }));
      }
      case "test":
        return this.tests[ask.id] ?? ACCEPTED;
      case "turn":
        return this.onTurn(ask);
    }
  }

  context() {
    return {
      globalArgs: {},
      ...(this.signal ? { signal: this.signal } : {}),
      logger: {
        info: (message: string, values?: Record<string, unknown>) => {
          this.logs.push(message + JSON.stringify(values ?? {}));
        },
      },
      writeResource: (
        spec: string,
        name: string,
        data: Record<string, unknown>,
      ) => {
        this.writes.push({ spec, data: structuredClone(data) });
        this.stored[name] = structuredClone(data);
        return Promise.resolve({ name });
      },
      readResource: (name: string) =>
        Promise.resolve(this.stored[name] ?? null),
    };
  }

  async #with<T>(work: () => Promise<T>): Promise<T> {
    const { amp, now, wait } = behaviour;
    behaviour.wait = (ms) => Promise.resolve(this.onWait(ms));
    // Every look at the clock is a second later.
    behaviour.now = () => new Date(this.clock += 1000);
    behaviour.amp = (ask) => Promise.resolve().then(() => this.answer(ask));
    try {
      return await work();
    } finally {
      Object.assign(behaviour, { amp, now, wait });
    }
  }

  /** Run the `run` method. */
  run(args: Partial<RunArgs> = {}): Promise<unknown> {
    return this.#with(() =>
      model.methods.run.execute(RunArgsSchema.parse(args), this.context())
    );
  }

  /** Ask `latest`; its text, or null without a listing. */
  async ask(): Promise<string | null> {
    await this.#with(() => model.methods.latest.execute({}, this.context()));
    const { items } = this.stored.answer as { items: { text: string }[] };
    return items[0]?.text ?? null;
  }

  // deno-lint-ignore no-explicit-any
  get result(): any {
    return this.stored.result;
  }
  // deno-lint-ignore no-explicit-any
  get change(): any {
    return this.stored.change;
  }
  /** The Claude line of the latest listing. */
  get claude(): { answer: string; text: string; credits: string } {
    return this.result.routes[0];
  }
}

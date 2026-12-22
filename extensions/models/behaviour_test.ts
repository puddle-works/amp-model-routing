/**
 * Tests of the behaviour, through both methods, with a stand-in amp. None of
 * them can start the real one.
 *
 * Run with: make test
 */
import {
  assert,
  assertEquals,
  assertFalse,
  assertMatch,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "jsr:@std/assert@1.0.19";
import { parse } from "jsr:@std/yaml@1.0.12";
import { ResultSchema } from "./amp_model_routing.ts";
import { argv, type Ask, childEnv, runAmp } from "./_lib/amp_cli.ts";
import { kindOf } from "./_lib/kinds.ts";
import {
  bad,
  conn,
  FINE,
  hung,
  id,
  ok,
  PAUSED,
  type Raw,
  REJECTED,
  World,
} from "./_lib/stand_in.ts";

const claude = (n: number, name: string, more: Partial<Raw> = {}) =>
  conn(n, name, "claude_sub", more);
const key = (n: number, name: string, more: Partial<Raw> = {}) =>
  conn(n, name, "anthropic", more);
const mapped = (modelMapping: string) => ({ config: { modelMapping } });
const two = () => new World([claude(0, "First"), claude(1, "Second")]);

// ---- AC1: the listing

Deno.test("AC1: a run lists each connection in the scope with type, state, priority and warnings", async () => {
  const w = new World([
    claude(1, "Second", { active: false }),
    claude(0, "First", {
      hasWarnings: true,
      warnings: ["The token expires soon", { text: "Rename it" }, { odd: 1 }],
    }),
  ], [key(0, "Shared")]);
  await w.run();
  assertEquals(
    w.result.items.map((i: Record<string, unknown>) => [
      i.priority,
      i.name,
      i.kind,
      i.on,
      i.paused,
      i.warnings,
    ]),
    [
      [0, "First", "Claude subscription", true, "no", [
        "The token expires soon",
        "Rename it",
        "Amp has a warning that couldn't be read",
      ]],
      [1, "Second", "Claude subscription", false, null, []],
    ],
  );
  await w.run({ scope: "workspace" });
  assertEquals(w.result.items.map((i: { name: string }) => i.name), ["Shared"]);
  assert(ResultSchema.safeParse(w.result).success);
  assertEquals(w.turns, []);
});

Deno.test("AC1: a list that can't be read fails the run and stores nothing", async () => {
  const answers = [
    bad("Error: secret words"),
    hung,
    ok("not json"),
    ok("{}"),
    ok('[{"id":"x"}]'),
    ok(JSON.stringify([claude(0, "A"), claude(0, "A")])),
  ];
  for (const scope of ["personal", "workspace"] as const) {
    for (const answer of answers) {
      const w = two();
      w.first = (a) =>
        a.do === "list" && a.scope === scope ? answer : undefined;
      const e = await assertRejects(() => w.run(), Error, `The ${scope} conn`);
      assertFalse(e.message.includes("secret"));
      assertEquals(w.writes, []);
    }
  }
});

Deno.test("no address, key or organisation id reaches a record, an error or a log", async () => {
  const w = new World([
    claude(0, "Me someone@example.com", {
      config: { accountEmail: "hide@example.com", headers: ["x-hide-header"] },
      createdBy: "Hidden Person",
      history: [{ actor: "Hidden Person" }],
      hasWarnings: true,
      warnings: ["Key sk-hidehidehidehide for hide@example.com"],
    }),
    claude(1, "Second"),
  ]);
  w.usage = [`**Claude Subscription "Second":** ${FINE}`];
  w.tests[id(0)] = ok("Success\norganization-id: org-hide\nHTTP 200");
  w.tests[id(1)] = bad("Error: org-hide\nHTTP 500");
  await w.run();
  await w.ask();
  const all = JSON.stringify([w.writes, w.logs]);
  for (const word of ["hide", "Hidden Person", "someone@"]) {
    assertFalse(all.includes(word), word);
  }
});

// ---- AC2: the credential tests

Deno.test("AC2: each connection is accepted, rejected or not tested with why", async () => {
  const w = new World([
    claude(0, "Good"),
    key(1, "Refused"),
    key(2, "Forbidden", { active: false }),
    key(3, "Broken"),
    key(4, "Slow"),
    key(5, "Reworded"),
    key(6, "Odd"),
    conn(7, "Chat", "chatgpt"),
    conn(8, "Url", "custom_url"),
    conn(9, "Open", "openai"),
    conn(10, "New", "never_seen"),
    conn(11, "Go", "opencode_go"),
  ]);
  w.tests = {
    [id(1)]: REJECTED,
    [id(2)]: bad("Error\n\nHTTP 403 Forbidden"),
    [id(3)]: bad("Error\n\nHTTP 500"),
    [id(4)]: hung,
    [id(5)]: ok("All good"),
    [id(6)]: bad("Error: no network"),
  };
  await w.run();
  assertEquals(
    w.result.items.map((
      i: { name: string; test: string; testNote: string },
    ) => [i.name, i.test, i.testNote]),
    [
      ["Good", "accepted", ""],
      ["Refused", "rejected", ""],
      ["Forbidden", "rejected", ""],
      ["Broken", "not tested", "the provider answered with HTTP 500"],
      ["Slow", "not tested", "amp gave no answer in time"],
      [
        "Reworded",
        "not tested",
        "amp's answer isn't in the form this version reads",
      ],
      ["Odd", "not tested", "amp ended with exit code 1"],
      ["Chat", "not tested", "Amp's check calls a model"],
      ["Url", "not tested", "Amp's check calls a model"],
      ["Open", "not tested", "Amp's check may call a model"],
      ["New", "not tested", "Amp's check may call a model"],
      ["Go", "accepted", ""],
    ],
  );
});

Deno.test("AC2: only the kinds whose check is known to call no model are ever tested", async () => {
  const kinds = [
    "claude_sub",
    "anthropic",
    "chatgpt",
    "openai_chatgpt",
    "openai",
    "xai_grok",
    "xai",
    "meta",
    "github_copilot",
    "google_ai_ultra",
    "google_ai_studio",
    "opencode_go",
    "openrouter",
    "custom_url",
    "amazon_bedrock",
    "constructor",
  ];
  const w = new World(kinds.map((k, n) => conn(n, k, k)));
  await w.run();
  assertEquals(
    w.asks.flatMap((a) =>
      a.do === "test" ? [kinds[Number(a.id.slice(-3))]] : []
    ),
    ["claude_sub", "anthropic", "github_copilot", "opencode_go"],
  );
});

Deno.test("AC2: without test nothing is tested, and a workspace connection amp can't find says why", async () => {
  const w = new World([claude(0, "First")], [key(1, "Shared")]);
  await w.run({ test: false });
  assertEquals(w.asks.filter((a) => a.do === "test"), []);
  assertEquals(w.result.items[0].testNote, "not asked for");
  w.tests[id(1)] = bad("Error: Model provider not found.");
  await w.run({ scope: "workspace" });
  assertEquals(
    w.result.items[0].testNote,
    "the amp CLI tests personal connections only",
  );
});

// ---- AC3: who serves a model, and credits

const routes: [string, World, string, string, RegExp, RegExp][] = [
  ["the first subscription", two(), "", "served", /^First /, /^not on its own/],
  [
    "a key",
    new World([key(0, "Key"), claude(1, "Sub")]),
    "",
    "served",
    /^Key /,
    /^no, not while it is on/,
  ],
  [
    "one that is off is skipped",
    new World([claude(0, "Off", { active: false }), claude(1, "On")]),
    "",
    "served",
    /^On /,
    /^not on its own/,
  ],
  [
    "personal before workspace, whatever the priority",
    new World([claude(5, "Mine")], [key(0, "Shared")]),
    "",
    "served",
    /^Mine .*personal/,
    /^not on its own/,
  ],
  [
    "workspace when nothing personal does",
    new World([conn(0, "Chat", "chatgpt")], [key(0, "Shared")]),
    "",
    "served",
    /^Shared .*workspace/,
    /^no, not while/,
  ],
  [
    "nothing serves it",
    new World([claude(0, "Sub")]),
    "deepseek/some-model",
    "amp",
    /^no connection; Amp itself$/,
    /^yes, unless the workspace blocks Amp-billed inference/,
  ],
  [
    "one that might come first",
    new World([conn(0, "Copilot", "github_copilot"), claude(1, "Sub")]),
    "",
    "can't tell",
    /^can't be told: Copilot comes first and might serve them; after it, Sub does/,
    /^can't be told$/,
  ],
  [
    "an unknown type",
    new World([conn(0, "New", "never_seen")]),
    "openai/some-model",
    "can't tell",
    /^can't be told: New comes first and might serve it$/,
    /^can't be told$/,
  ],
  [
    "a ChatGPT subscription for an OpenAI model",
    new World([conn(0, "Chat", "chatgpt"), conn(1, "Key", "openai")]),
    "openai/some-model",
    "can't tell",
    /Chat comes first .* Key does/,
    /^can't be told$/,
  ],
];
/** One of the routes above. Each has its own test line, so its name can be found. */
const routed = (wanted: string) => async () => {
  const [, w, model, answer, text, credits] = routes.find(([name]) =>
    name === wanted
  )!;
  await w.run({ model });
  assertEquals(w.result.routes[0].target, "Claude models");
  const r = w.result.routes.at(-1);
  assertEquals(r.target, model || "Claude models");
  assertEquals(r.answer, answer);
  assertMatch(r.text, text);
  assertMatch(r.credits, credits);
};
Deno.test("AC3: the first subscription", routed("the first subscription"));
Deno.test("AC3: a key", routed("a key"));
Deno.test(
  "AC3: one that is off is skipped",
  routed("one that is off is skipped"),
);
Deno.test(
  "AC3: personal before workspace, whatever the priority",
  routed("personal before workspace, whatever the priority"),
);
Deno.test(
  "AC3: workspace when nothing personal does",
  routed("workspace when nothing personal does"),
);
Deno.test("AC3: nothing serves it", routed("nothing serves it"));
Deno.test(
  "AC3: one that might come first",
  routed("one that might come first"),
);
Deno.test("AC3: an unknown type", routed("an unknown type"));
Deno.test(
  "AC3: a ChatGPT subscription for an OpenAI model",
  routed("a ChatGPT subscription for an OpenAI model"),
);
Deno.test("AC3: every route above has its test", () =>
  assertEquals(routes.length, 9));

Deno.test("AC3: a paused subscription is passed over only for another of its type", async () => {
  const w = two();
  w.usage = [
    `**Claude Subscription "First":** ${PAUSED}`,
    `**Claude Subscription "Second":** ${FINE}`,
  ];
  await w.run();
  assertEquals(w.claude.answer, "served");
  assertMatch(w.claude.text, /^Second /);
  assertEquals(w.result.items[0].paused, "yes");

  const k = new World([claude(0, "Sub"), key(1, "Key")]);
  k.usage = [`**Claude Subscription "Sub":** ${PAUSED}`];
  await k.run();
  assertEquals(k.claude.answer, "paused");
  assertMatch(k.claude.text, /^none now: Sub is paused/);
  assertMatch(k.claude.credits, /^yes, if you choose them: threads stop/);
});

Deno.test("AC3: a pause that can't be read is said to be so", async () => {
  const lines: [string[], string][] = [
    [[], "not known"],
    [['**Claude Subscription "Other":** ' + FINE], "not known"],
    [['**Claude Subscription "First":** resting until noon'], "not known"],
    [['**Claude Subscription "First":** paused by you'], "not known"],
    [[
      '**Claude Subscription "First":** 5-hour limit 90% remaining; weekly limit 0% remaining',
    ], "not known"],
    [['**Claude Subscription "First":** weekly limit 10% remaining'], "no"],
    [[`**Claude Subscription:** ${PAUSED}`], "yes"],
    [[`- **Claude Subscription:** ${FINE}`], "no"],
    [[
      `**Claude Subscription:** ${FINE}`,
      `**Claude Subscription:** ${PAUSED}`,
    ], "not known"],
    [[
      `**Claude Subscription "First":** ${FINE}`,
      `**Claude Subscription "First":** ${PAUSED}`,
    ], "not known"],
    [[`**Claude Subscription Extra "First":** ${FINE}`], "not known"],
  ];
  for (const [usage, paused] of lines) {
    const w = new World([claude(0, "First")]);
    w.usage = usage;
    await w.run();
    assertEquals(w.result.items[0].paused, paused, usage.join());
    if (paused === "not known") {
      assertEquals(w.claude.answer, "pause not known");
      assertMatch(w.claude.text, /unless Amp has paused it/);
      assertMatch(w.claude.credits, /^can't be told: if it is paused/);
    }
  }
  const w = two();
  w.first = (a) => a.do === "usage" ? hung : undefined;
  await w.run();
  assertEquals(w.claude.answer, "pause not known");
});

Deno.test("AC3: an unnamed usage line belongs to the one connection no other line names", async () => {
  const w = two();
  w.usage = [
    `**Claude Subscription:** ${PAUSED}`,
    `**Claude Subscription "Second":** ${FINE}`,
  ];
  await w.run();
  assertEquals(w.result.items.map((i: { paused: string }) => i.paused), [
    "yes",
    "no",
  ]);
  // Two could be meant, so neither is.
  w.personal.push(claude(2, "Third"));
  await w.run();
  assertEquals(w.result.items.map((i: { paused: string }) => i.paused), [
    "not known",
    "no",
    "not known",
  ]);
  // Two with one name: whose line it is can't be told.
  const same = new World([claude(0, "Same"), claude(1, "Same")]);
  same.usage = [`**Claude Subscription "Same":** ${FINE}`];
  await same.run();
  assertEquals(same.claude.answer, "pause not known");
});

Deno.test("AC3: a rejected or untested credential is said beside the answer", async () => {
  const w = two();
  w.tests[id(0)] = REJECTED;
  await w.run();
  assertMatch(w.claude.text, /^First .*, but its credential was rejected$/);
  await w.run({ test: false });
  assertMatch(w.claude.text, /^First .*, its credential wasn't tested$/);
});

const mappings: [string, string, string][] = [
  // mapping, model, answer
  ["anthropic/claude-a", "anthropic/claude-a", "served"],
  ["anthropic/claude-a", "anthropic/claude-ab", "amp"],
  ["anthropic/*,-anthropic/claude-a", "anthropic/claude-a", "amp"],
  ["-anthropic/claude-a\nanthropic/*", "anthropic/claude-a", "served"],
  ["*/claude-a", "anthropic/claude-a", "served"],
  ["*", "anthropic/claude-a", "served"],
  ["*/*", "anthropic/claude-a", "served"],
  ["# anthropic/claude-a\nopenai/x", "anthropic/claude-a", "amp"],
  ["anthropic/claude-a -> other/name", "anthropic/claude-a", "served"],
  ["anthropic/claude-a -> other/name", "other/name", "amp"],
  ["openai/x # and more", "openai/x", "served"],
  ["anthropic/cl*de-a", "anthropic/claude-a", "can't tell"],
  ["-anthropic/claude-a", "anthropic/claude-b", "can't tell"],
  ["# nothing", "anthropic/claude-a", "can't tell"],
];
Deno.test("AC3: a mapping decides by its last matching pattern", async () => {
  for (const [mapping, model, answer] of mappings) {
    const w = new World([conn(0, "Router", "openrouter", mapped(mapping))]);
    await w.run({ model });
    assertEquals(w.result.routes[1].answer, answer, `${mapping} ${model}`);
  }
});

Deno.test("AC3: a connection that serves only some Claude models is named and passed", async () => {
  const cases: [string, "some" | "all" | "none"][] = [
    ["anthropic/claude-a", "some"],
    ["anthropic/claude-a*", "some"],
    ["*-a", "some"],
    ["anthropic/*,-anthropic/claude-a", "some"],
    ["anthropic/*,-*-a", "some"],
    ["-anthropic/claude-a,anthropic/*", "all"],
    ["anthropic/claude-*", "all"],
    ["anthropic/claude-a,-anthropic/*", "none"],
    ["openai/*", "none"],
  ];
  for (const [mapping, how] of cases) {
    const w = new World([
      conn(0, "Router", "openrouter", mapped(mapping)),
      claude(1, "Sub"),
    ]);
    await w.run();
    assertEquals(
      w.claude.text.startsWith(how === "all" ? "Router " : "Sub "),
      true,
      mapping,
    );
    assertEquals(
      w.claude.text.includes("Some of them may go to Router"),
      how === "some",
      mapping,
    );
  }
});

// ---- AC4: turning one connection on or off

Deno.test("AC4: turning a named connection off changes only it, once, and the read-back shows it off", async () => {
  for (const connection of ["First", id(0)]) {
    const w = two();
    const { dataHandles } = await w.run({ connection, state: "off" }) as {
      dataHandles: { name: string }[];
    };
    // swamp refuses a run that hands back one name twice.
    assertEquals(dataHandles.map((h) => h.name), ["change", "result"]);
    assertEquals(w.turns, [{ do: "turn", id: id(0), state: "off" }]);
    assertEquals(w.personal.map((c) => c.active), [false, true]);
    assertEquals(
      w.writes.map((x) => [x.spec, x.data.outcome ?? null]),
      [["change", "sent"], ["change", "done"], ["result", null], [
        "result",
        null,
      ]],
    );
    const { at, ...change } = w.change;
    assert(at < w.result.ranAt);
    assertEquals(change, {
      id: id(0),
      name: "First",
      asked: "off",
      before: "on",
      after: "off",
      outcome: "done",
      note: "",
    });
    assertEquals(w.result.items[0].on, false);
    assertMatch(w.claude.text, /^Second /);
  }
});

Deno.test("AC4: turning on, and nothing sent when it is so already", async () => {
  const w = two();
  w.set(id(0), false);
  await w.run({ connection: "First", state: "on" });
  assertEquals(w.turns.length, 1);
  assertEquals([w.change.before, w.change.after, w.change.outcome], [
    "off",
    "on",
    "done",
  ]);
  await w.run({ connection: "First", state: "on" });
  assertEquals(w.turns.length, 1);
  assertEquals(w.change.outcome, "already so");
});

/** A turn-off that must be refused, or not. */
async function off(w: World, why: RegExp | null, more = {}) {
  const run = () => w.run({ connection: "First", state: "off", ...more });
  if (!why) {
    await run();
    assertEquals(w.turns.length, 1);
    return;
  }
  const e = await assertRejects(run, Error);
  assertMatch(e.message, why);
  assertStringIncludes(e.message, "Nothing was changed");
  assertEquals([w.turns, w.writes], [[], []]);
}

Deno.test("AC4: turning off what nothing surely takes over is refused, unless allowCredits is given", async () => {
  const alone = () => new World([claude(0, "First")]);
  await off(alone(), /no other connection serves Claude models/);
  await off(alone(), null, { allowCredits: true });
  // Its own state doesn't matter to what comes next.
  const next = (more: Raw, usage = FINE) => {
    const w = new World([claude(0, "First"), more]);
    w.usage = [
      `**Claude Subscription "First":** ${FINE}`,
      `**Claude Subscription "Next":** ${usage}`,
    ];
    return w;
  };
  await off(next(claude(1, "Next")), null);
  await off(next(key(1, "Next")), null);
  await off(
    next(claude(1, "Next"), PAUSED),
    /Next would come next .* is paused/,
  );
  await off(next(claude(1, "Next"), "resting"), /can't be told/);
  await off(next(claude(1, "Next", { active: false })), /no other connection/);
  await off(next(conn(1, "Next", "github_copilot")), /can't be told/);
  for (
    const [answer, said] of [[REJECTED, "rejected"], [
      hung,
      "not tested",
    ]] as const
  ) {
    const w = next(key(1, "Next"));
    w.tests[id(1)] = answer;
    await off(w, new RegExp(`its credential was ${said}`));
  }
  // What the default serves isn't known.
  await off(
    new World([conn(0, "First", "chatgpt"), conn(1, "Key", "openai")]),
    /it can't be told what it serves/,
  );
});

Deno.test("AC4: a good key doesn't count while a paused or rejected subscription is ahead of it", async () => {
  const w = (key0: number, sub: number, usage: string) => {
    const w = new World([
      claude(0, "First"),
      claude(sub, "Bad"),
      key(key0, "Key"),
    ]);
    w.usage = [
      `**Claude Subscription "First":** ${FINE}`,
      `**Claude Subscription "Bad":** ${usage}`,
    ];
    return w;
  };
  await off(w(2, 1, PAUSED), /Bad would come next/);
  await off(w(1, 2, PAUSED), null);
  const rejected = w(2, 1, FINE);
  rejected.tests[id(1)] = REJECTED;
  await off(rejected, /Bad would take over .* rejected/);
});

Deno.test("AC4: one passed over for serving only some Claude models must work too", async () => {
  const w = () =>
    new World([
      claude(0, "First"),
      claude(1, "Part", mapped("anthropic/claude-a")),
      key(2, "Key"),
    ]);
  await off(w(), null);
  const paused = w();
  paused.usage[1] = `**Claude Subscription "Part":** ${PAUSED}`;
  await off(paused, /Part would take some of Claude models and is paused/);
  const rejected = w();
  rejected.tests[id(1)] = REJECTED;
  await off(rejected, /Part would take over .* rejected/);
});

Deno.test("AC4: with a mapping, every model it names must be taken over", async () => {
  const w = (mapping: string, more: Raw[]) =>
    new World([conn(0, "First", "opencode_go", mapped(mapping)), ...more]);
  const other = (mapping: string) =>
    conn(1, "Go", "opencode_go", mapped(mapping));
  await off(w("x/a\nx/b", [other("x/a,x/b")]), null);
  await off(
    w("x/a\nx/b", [other("x/b,x/a,-x/b")]),
    /no other connection serves x\/b/,
  );
  await off(w("anthropic/*", [key(1, "Key")]), null);
  await off(w("x/*", [other("x/*")]), /it can't be told what it serves/);
});

Deno.test("AC4: turning on is refused where Amp may turn another off", async () => {
  for (
    const [type, allowed] of [
      ["claude_sub", true],
      ["openai_chatgpt", true],
      ["anthropic", true],
      ["openrouter", true],
      ["chatgpt", false],
      ["xai_grok", false],
      ["github_copilot", false],
      ["never_seen", false],
    ] as const
  ) {
    const w = new World([
      conn(0, "First", type, { active: false }),
      conn(1, "Other", type),
    ]);
    const run = () => w.run({ connection: "First", state: "on" });
    if (allowed) await run();
    else {await assertRejects(
        run,
        Error,
        "Other is on, and Amp may turn it off",
      );}
    assertEquals(w.turns.length, allowed ? 1 : 0, type);
    assertEquals(kindOf(`model_provider_${type}`).together, allowed);
  }
});

Deno.test("AC4: a change the read-back doesn't bear out has failed, is stored and is never repeated", async () => {
  const cases: [string, (w: World) => void, RegExp, string | null][] = [
    ["ignored", (w) => w.onTurn = () => ok("done"), /it is still on/, "on"],
    [
      "refused",
      (w) => w.onTurn = () => bad("Error: secret words"),
      /it is still on/,
      "on",
    ],
    [
      "another too",
      (w) =>
        w.onTurn = () => {
          w.set(id(0), false);
          w.set(id(1), false);
          return ok("done");
        },
      /Second was turned off too; .* activate 0000/,
      "off",
    ],
    [
      "moved",
      (w) =>
        w.onTurn = () => {
          w.set(id(0), false);
          w.personal[1].priority = 7;
          return ok("done");
        },
      /Second moved from priority 1 to 7/,
      "off",
    ],
    [
      "gone",
      (w) =>
        w.onTurn = () => {
          w.personal = w.personal.slice(1);
          return ok("done");
        },
      /no longer in the list/,
      null,
    ],
  ];
  for (const [name, prepare, why, after] of cases) {
    const w = two();
    prepare(w);
    const e = await assertRejects(
      () => w.run({ connection: "First", state: "off" }),
      Error,
    );
    assertMatch(e.message, why, name);
    assertFalse(e.message.includes("secret"));
    assertEquals(w.turns.length, 1, name);
    assertEquals([w.change.outcome, w.change.after], ["failed", after], name);
    // The listing from the read-back is stored, so the answer isn't the old state.
    assertEquals(w.writes.filter((x) => x.spec === "result").length, 1, name);
    assertEquals(
      w.result.items[0].testNote,
      "not yet, a change came first",
      name,
    );
    assertMatch(await w.ask() ?? "", /^Amp model routing/, name);
  }
});

Deno.test("AC4: a time-out that did change it is done, by the read-back", async () => {
  const w = two();
  w.onTurn = () => {
    w.set(id(0), false);
    return hung;
  };
  await w.run({ connection: "First", state: "off" });
  assertEquals([w.change.outcome, w.turns.length], ["done", 1]);
});

Deno.test("AC4: without a read-back the state is not known, and the answer says so", async () => {
  const w = two();
  await w.run();
  let sent = false;
  w.onTurn = () => {
    sent = true;
    return ok("done");
  };
  w.first = (a) => sent && a.do === "list" ? hung : undefined;
  await assertRejects(
    () => w.run({ connection: "First", state: "off" }),
    Error,
    "its state is not known",
  );
  assertEquals([w.change.outcome, w.change.after], ["failed", null]);
  assertMatch(
    await w.ask() ?? "",
    /^A change to First at .* its result is not known\. This listing is from before it\.\nAmp model/,
  );
});

Deno.test("AC4: a run that dies on the way leaves the change on record and the answer says so", async () => {
  // Between sending and the read-back.
  const w = two();
  await w.run();
  w.stored.change = {
    at: new Date(w.clock + 5000).toISOString(),
    id: id(0),
    name: "First",
    asked: "off",
    before: "on",
    after: null,
    outcome: "sent",
    note: "",
  };
  assertMatch(await w.ask() ?? "", /^A change to First .* not known/);
  // Between the read-back and the listing.
  Object.assign(w.stored.change, { outcome: "done", after: "off" });
  assertMatch(await w.ask() ?? "", /^First was turned off at .* before it\.\n/);
  Object.assign(w.stored.change, { outcome: "failed", after: "on", note: "x" });
  assertMatch(await w.ask() ?? "", /^A change to First at .* failed: x\. /);
  // The next listing is newer.
  w.clock += 10_000;
  await w.run();
  assertMatch(await w.ask() ?? "", /^Amp model routing/);
});

Deno.test("AC4: a run cancelled before the change sends nothing; one cancelled after it still reads back", async () => {
  const before = two();
  const a = new AbortController();
  before.signal = a.signal;
  before.first = (ask) => {
    if (ask.do === "test") a.abort();
    return undefined;
  };
  await assertRejects(() => before.run({ connection: "First", state: "off" }));
  assertEquals([before.turns, before.writes], [[], []]);

  const after = two();
  const b = new AbortController();
  after.signal = b.signal;
  after.onTurn = (ask) => {
    after.set(ask.id, false);
    b.abort();
    return ok("done");
  };
  await assertRejects(() => after.run({ connection: "First", state: "off" }));
  assertEquals([after.change.outcome, after.turns.length], ["done", 1]);
  assertEquals(after.result.items[0].on, false);
});

// ---- AC5: nothing changes unasked

Deno.test("AC5: without both a connection and on or off, nothing changes and nothing is started", async () => {
  for (
    const args of [
      { connection: "First" },
      { state: "off" },
      { connection: "First", state: "OFF" },
      { connection: "First", state: "toggle" },
      { scope: "everything" },
      { model: "--help" },
      { model: "claude" },
    ]
  ) {
    const w = two();
    await assertRejects(() => w.run(args), Error);
    assertEquals([w.asks, w.writes], [[], []], JSON.stringify(args));
  }
  const w = two();
  await w.run({ allowCredits: true, model: "anthropic/claude-a" });
  assertEquals(w.turns, []);
  assertEquals(w.writes.map((x) => x.spec), ["result"]);
});

Deno.test("AC5: a name that fits none, several or a workspace connection changes nothing", async () => {
  for (
    const [connection, why] of [
      ["first", "No personal connection"],
      ["Fir", "No personal connection"],
      ["claude_sub", "No personal connection"],
      ["--yes", "No personal connection"],
      ["Same", "Several personal connections"],
      ["Shared", "That is a workspace connection"],
    ]
  ) {
    const w = new World(
      [claude(0, "First"), claude(1, "Same"), key(2, "Same")],
      [key(3, "Shared")],
    );
    await assertRejects(() => w.run({ connection, state: "off" }), Error, why);
    assertEquals([w.turns, w.writes], [[], []], connection);
  }
});

// ---- AC6: the phrase

Deno.test("AC6: the answer is the latest listing and which connection serves Claude models", async () => {
  const w = new World([
    claude(0, "First"),
    claude(1, "Second"),
    key(2, "Old", { active: false }),
  ]);
  w.usage[0] = `**Claude Subscription "First":** ${PAUSED}`;
  w.tests[id(2)] = REJECTED;
  await w.run();
  const asked = w.asks.length;
  assertEquals(
    await w.ask(),
    `Amp model routing, personal connections, read 2026-12-01 10:00 UTC
- 0 First (Claude subscription): on, paused by Amp; credential accepted
- 1 Second (Claude subscription): on; credential accepted
- 2 Old (Anthropic API key): off; credential rejected
Claude models: Second (Claude subscription, personal). Amp credits: not on its own; Amp offers credits when the subscription reaches its limit.`,
  );
  assertEquals(w.asks.length, asked, "asking starts nothing");
});

Deno.test("AC6: with no listing there is no item, so the recipe gives its empty answer", async () => {
  const w = two();
  assertEquals(await w.ask(), null);
  assertEquals(w.asks, []);
});

Deno.test("AC6: the recipe answers the agreed phrase and nothing near it, from latest only", async () => {
  const wf = parse(
    await Deno.readTextFile(
      new URL(
        "../../workflows/workflow-amp-model-routing-recipe.yaml",
        import.meta.url,
      ),
    ),
    // deno-lint-ignore no-explicit-any
  ) as any;
  const recipe = JSON.parse(wf.tags.puddlerouterRecipe);
  const pattern = new RegExp(recipe.pattern, "i");
  for (
    const yes of [
      "amp model routing",
      "amp model routing?",
      "Amp model routing.",
    ]
  ) {
    assertMatch(yes, pattern);
  }
  for (
    const no of [
      "amp model",
      "amp model routing off",
      "turn amp model routing off",
      "my amp model routing",
    ]
  ) {
    assertFalse(pattern.test(no), no);
  }
  assertEquals(recipe.empty, "No model routing has been read yet.");
  const steps = wf.jobs.flatMap((j: { steps: unknown[] }) => j.steps);
  assertEquals(steps.length, 1);
  assertEquals(steps[0].task.methodName, "latest");
  assertEquals(steps[0].task.inputs, {});
});

// ---- The program that is run

Deno.test("amp is only ever asked these things, and an id that isn't one is refused", () => {
  const base = ["--no-color", "config", "model-providers"];
  const asks: [Ask, string[]][] = [
    [{ do: "usage" }, ["--no-color", "usage"]],
    [{ do: "list", scope: "personal" }, [...base, "list", "--json"]],
    [{ do: "list", scope: "workspace" }, [
      ...base,
      "list",
      "--json",
      "--workspace",
    ]],
    [{ do: "show", scope: "workspace", id: id(1) }, [
      ...base,
      "show",
      "--workspace",
      id(1),
    ]],
    [{ do: "test", id: id(1) }, [...base, "test", id(1)]],
    [{ do: "turn", id: id(1), state: "on" }, [...base, "activate", id(1)]],
    [{ do: "turn", id: id(1), state: "off" }, [
      ...base,
      "deactivate",
      "--yes",
      id(1),
    ]],
  ];
  for (const [ask, args] of asks) assertEquals(argv(ask), args);
  for (const wrong of ["claude_sub", "--yes", "", `${id(1)} x`]) {
    assertThrows(() => argv({ do: "turn", id: wrong, state: "off" }), Error);
  }
});

Deno.test("amp gets a small environment, without the thread around the run", () => {
  assertEquals(
    childEnv({
      PATH: "/p",
      HOME: "/h",
      AMP_API_KEY: "k",
      HTTPS_PROXY: "p",
      AMP_THREAD_ID: "t",
      AMP_CURRENT_THREAD_ID: "t",
      OTHER_TOKEN: "x",
    }),
    {
      PATH: "/p",
      HOME: "/h",
      AMP_API_KEY: "k",
      HTTPS_PROXY: "p",
      NO_COLOR: "1",
      AMP_SKIP_UPDATE_CHECK: "1",
    },
  );
});

/** A folder with an `amp` that is this shell script; the only `amp` these tests can start. */
async function withScript(
  script: string,
  work: (env: Record<string, string>, dir: string) => Promise<void>,
) {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.writeTextFile(`${dir}/amp`, `#!/bin/sh\n${script}\n`);
    await Deno.chmod(`${dir}/amp`, 0o755);
    await work(
      childEnv({ PATH: `${dir}:/usr/bin:/bin`, AMP_THREAD_ID: "T-invented" }),
      dir,
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test("the program's answer, exit code, closed input and environment", async () => {
  await withScript(
    'cat; echo "$# $3"; env | grep -c THREAD; echo why >&2; exit 3',
    async (env) => {
      const done = await runAmp(["a", "b", "c d; e"], env, 5000);
      assertEquals(done, {
        code: 3,
        stdout: "3 c d; e\n0\n",
        stderr: "why\n",
        failure: null,
      });
    },
  );
});

Deno.test("a program that hangs, with a child, is stopped at its limit or when cancelled", async () => {
  await withScript("sleep 30 & sleep 30", async (env) => {
    const started = Date.now();
    assertEquals((await runAmp([], env, 200)).failure, "timeout");
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 200);
    assertEquals((await runAmp([], env, 9000, stop.signal)).failure, "stopped");
    assertEquals((await runAmp([], env, 9000, stop.signal)).failure, "stopped");
    assert(Date.now() - started < 5000);
  });
});

Deno.test("without amp on the PATH it is missing", async () => {
  const dir = await Deno.makeTempDir();
  try {
    assertEquals((await runAmp([], { PATH: dir }, 1000)).failure, "missing");
  } finally {
    await Deno.remove(dir);
  }
});

// ---- Found by the first code check

Deno.test("AC4: a run that finds it so already stores a listing at once, so an unknown change isn't hidden", async () => {
  const w = two();
  await w.run();
  w.set(id(0), false);
  w.stored.change = {
    at: new Date(w.clock + 500).toISOString(),
    id: id(0),
    name: "First",
    asked: "off",
    before: "on",
    after: null,
    outcome: "sent",
    note: "",
  };
  const stop = new AbortController();
  w.signal = stop.signal;
  w.first = (a) => {
    if (a.do === "test") stop.abort();
    return undefined;
  };
  await assertRejects(() => w.run({ connection: "First", state: "off" }));
  assertEquals(w.change.outcome, "already so");
  assertMatch(await w.ask() ?? "", /- 0 First \(Claude subscription\): off/);
});

Deno.test("AC3: credits also cover the Claude models that may go to a subscription passed over", async () => {
  const lines: [string, RegExp][] = [
    [
      PAUSED,
      /^no, not while it is on; for those that may go to Part: yes, if you choose them/,
    ],
    [FINE, /; for those that may go to Part: not on its own/],
    ["resting", /; for those that may go to Part: can't be told/],
  ];
  for (const [usage, credits] of lines) {
    const w = new World([
      claude(0, "Part", mapped("anthropic/claude-a")),
      key(1, "Key"),
    ]);
    w.usage = [`**Claude Subscription "Part":** ${usage}`];
    await w.run();
    assertMatch(w.claude.text, /Some of them may go to Part instead/);
    assertMatch(w.claude.credits, credits);
  }
});

Deno.test("AC3: a comma in a mapping's comment doesn't start a pattern", async () => {
  const w = () =>
    new World([
      claude(0, "First"),
      conn(
        1,
        "Router",
        "opencode_go",
        mapped("x/a\n# off for now, anthropic/claude-*"),
      ),
    ]);
  await off(w(), /no other connection serves Claude models/);
});

Deno.test("AC3: a usage line with any part that isn't known is not known", async () => {
  for (
    const [usage, paused] of [
      ["weekly limit reached; 5-hour limit 80% remaining", "not known"],
      ["weekly limit 60% remaining; on hold by Amp", "not known"],
      [
        "5-hour limit 61% remaining, resets in 2 hours (2026-12-23T00:20Z); Some.Model weekly limit 50% remaining, resets in 4 days (2026-12-27T02:00Z), last seen 4 days ago; last seen 1 minute ago while Amp used it - https://ampcode.com/settings/model-routing",
        "no",
      ],
    ]
  ) {
    const w = new World([claude(0, "First")]);
    w.usage = [`**Claude Subscription "First":** ${usage}`];
    await w.run();
    assertEquals(w.result.items[0].paused, paused, usage);
  }
});

Deno.test("the input is stored without an address in it, and warnings without anything like a key", async () => {
  const name = "Mine hide@example.com";
  const parts = ["Aiza9hideHIDE", "hideHIDE99hide"];
  const w = new World([
    claude(0, name, {
      hasWarnings: true,
      warnings: [
        `Token ${parts.join("")} is old`,
        "Uses anthropic/claude-some-5-6-20261101",
        ...Array.from({ length: 11 }, (_, i) => `Note ${i}`),
      ],
    }),
    claude(1, "Second"),
  ]);
  await w.run({ connection: name, state: "off", allowCredits: true });
  assertFalse(JSON.stringify([w.writes, w.logs]).includes("hide"));
  const { warnings } = w.result.items[0];
  assertEquals(warnings[1], "Uses anthropic/claude-some-5-6-20261101");
  assertEquals([warnings.length, warnings[10]], [11, "and 3 more"]);
});

Deno.test("AC4: when only the listing after a done change fails, the error says the change was made", async () => {
  const w = two();
  let lists = 0;
  w.first = (a) =>
    a.do === "list" && w.turns.length && ++lists > 1 ? hung : undefined;
  await assertRejects(
    () => w.run({ connection: "First", state: "off" }),
    Error,
    "First was turned off and read back, but the listing after it failed: The personal connections couldn't be read",
  );
  assertEquals(w.change.outcome, "done");
});

Deno.test("AC4: the change waits until swamp has had time to keep its record, and a cancel in that time sends nothing", async () => {
  const w = two();
  const waited: number[] = [];
  w.onWait = (ms) => {
    waited.push(ms);
    assertEquals([w.change.outcome, w.turns], ["sent", []]);
  };
  await w.run({ connection: "First", state: "off" });
  assertEquals(waited, [3000]);
  await w.run();
  assertEquals(waited, [3000]);

  const c = two();
  const stop = new AbortController();
  c.signal = stop.signal;
  c.onWait = () => stop.abort();
  await assertRejects(() => c.run({ connection: "First", state: "off" }));
  assertEquals(c.turns, []);
  assertEquals([c.change.outcome, c.change.after], ["failed", "on"]);
  assertEquals(c.change.note, "cancelled before it was sent");
});

// ---- Found by the second code check

Deno.test("AC3: a usage line that speaks of a pause in other words is not known", async () => {
  for (
    const usage of [
      "Paused 5-hour limit 40% remaining",
      "weekly limit 40% remaining, resets in 2 days and paused until then",
    ]
  ) {
    const w = new World([claude(0, "First")]);
    w.usage = [`**Claude Subscription "First":** ${usage}`];
    await w.run();
    assertEquals(w.result.items[0].paused, "not known", usage);
  }
});

Deno.test("AC3: a mapping's comments end with its lines, also with Windows line ends", async () => {
  const mapping = "x/a\r\n# off for now, anthropic/claude-*\r\nx/b";
  const w = new World([
    claude(0, "First"),
    conn(1, "Router", "opencode_go", mapped(mapping)),
  ]);
  await off(w, /no other connection serves Claude models/);
});

Deno.test("AC1: a long name of letters and digits is kept", async () => {
  const names = ["Claude-Max-20x-Personal", "my_claude_subscription_2"];
  const w = new World(names.map((name, n) => claude(n, name)));
  await w.run();
  assertEquals(w.result.items.map((i: { name: string }) => i.name), names);
});

Deno.test("AC3: credits for a paused subscription passed over follow the one of its type that takes over", async () => {
  const part = claude(0, "Part", mapped("anthropic/claude-a"));
  const usage = [
    `**Claude Subscription "Part":** ${PAUSED}`,
    `**Claude Subscription "Second":** ${FINE}`,
  ];
  const w = new World([part, claude(1, "Second")]);
  w.usage = usage;
  await w.run();
  assertMatch(w.claude.credits, /^not on its own;[^;]*$/);

  const between = new World([part, key(1, "Key"), claude(2, "Second")]);
  between.usage = usage;
  await between.run();
  assertMatch(
    between.claude.credits,
    /^no, not while it is on; for those that may go to Part: not on its own/,
  );
});

Deno.test("AC4: a cancel in the last check after a done change still says the change was made", async () => {
  const w = two();
  let tests = 0;
  const stop = new AbortController();
  w.signal = stop.signal;
  w.first = (a) => {
    if (a.do === "test" && w.turns.length && ++tests === 2) stop.abort();
    return undefined;
  };
  await assertRejects(
    () => w.run({ connection: "First", state: "off" }),
    Error,
    "First was turned off and read back, but the listing after it failed",
  );
  assertEquals(w.change.outcome, "done");
});

// ---- Found by the third code check

Deno.test("a warning's addresses and keys are hidden whole, however long or broken up", async () => {
  const mixed = ["Aiza9hideHIDE", "hideHIDE99hide"];
  const w = new World([claude(0, "First", {
    hasWarnings: true,
    warnings: [
      "Account hide@tenant1234567890abcdefgh.example.com",
      "Account hide.smithlonglonglonglong12345@example.com",
      `Token ${mixed.join("\u0007")} is old`,
      `${"x ".repeat(90)}${mixed.join("")}`,
    ],
  })]);
  await w.run();
  const { warnings } = w.result.items[0];
  assertEquals(warnings.slice(0, 3), [
    "Account (hidden)",
    "Account (hidden)",
    "Token (hidden) is old",
  ]);
  assertFalse(
    /hide|smith|tenant|Aiza/.test(warnings.join().replaceAll("(hidden)", "")),
  );
});

Deno.test("AC3: a usage line that speaks of being stopped in other words is not known", async () => {
  for (
    const [usage, paused] of [
      ["Suspended 5-hour limit 40% remaining", "not known"],
      [
        "weekly limit 40% remaining, resets in 2 days and suspended until then",
        "not known",
      ],
      [
        "weekly limit 40% remaining, resets in 2 days and something else",
        "not known",
      ],
      ["blocked weekly limit 40% remaining", "not known"],
      ["weekly limit 40% remaining, resets in 1 day 3 hours", "no"],
      ["weekly limit 40% remaining, resets in 2 hours and 5 minutes", "no"],
      ["weekly limit 40% remaining, resets in less than a minute", "no"],
    ]
  ) {
    const w = new World([claude(0, "First")]);
    w.usage = [`**Claude Subscription "First":** ${usage}`];
    await w.run();
    assertEquals(w.result.items[0].paused, paused, usage);
  }
});

Deno.test("AC1: a name with the word key or token in it is kept, one with a key in it is not", async () => {
  const names = ["key-anthropic-personal", "my-token-for-claude-work"];
  const w = new World([
    ...names.map((name, n) => claude(n, name)),
    claude(2, "Old token_" + "hidehidehide12345"),
    claude(3, "Old sk-" + "hidehidehidehide"),
  ]);
  await w.run();
  assertEquals(w.result.items.map((i: { name: string }) => i.name), [
    ...names,
    "Old (hidden)",
    "Old (hidden)",
  ]);
});

Deno.test("AC3: of two subscriptions with one priority, the other takes over from a paused one for credits too", async () => {
  const w = new World([
    claude(0, "Part", { ...mapped("anthropic/claude-a"), priority: 0 }),
    claude(1, "Second", { priority: 0 }),
  ]);
  w.usage = [
    `**Claude Subscription "Part":** ${PAUSED}`,
    `**Claude Subscription "Second":** ${FINE}`,
  ];
  await w.run();
  assertMatch(w.claude.credits, /^not on its own;[^;]*$/);
});

Deno.test("AC4: a cancel with only a text as its reason is said in full after a done change", async () => {
  const w = two();
  let tests = 0;
  const stop = new AbortController();
  w.signal = stop.signal;
  w.first = (a) => {
    if (a.do === "test" && w.turns.length && ++tests === 2) {
      stop.abort("time is up");
    }
    return undefined;
  };
  await assertRejects(
    () => w.run({ connection: "First", state: "off" }),
    Error,
    "the listing after it failed: time is up",
  );
});

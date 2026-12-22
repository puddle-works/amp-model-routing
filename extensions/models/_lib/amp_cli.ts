/**
 * Running the amp CLI, the only program this extension starts. Everything it
 * may ask is a {@link Ask}; nothing else can be turned into a command.
 *
 * @module
 */

/** Whose connections. */
export type Scope = "personal" | "workspace";

/** The only things this extension ever asks amp. */
export type Ask =
  | { do: "list"; scope: Scope }
  | { do: "show"; scope: Scope; id: string }
  | { do: "test"; id: string }
  | { do: "usage" }
  | { do: "turn"; id: string; state: "on" | "off" };

/** A finished command, or why there is none. */
export interface Done {
  code: number;
  stdout: string;
  stderr: string;
  /** Null when amp ran and ended by itself. */
  failure: null | "timeout" | "missing" | "stopped";
}

/** Asks amp one thing. Tests pass a stand-in. */
export type Amp = (ask: Ask, signal?: AbortSignal) => Promise<Done>;

/** How long one command may take. */
export const LIMIT_MS = 30_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether an id has the only form that is ever passed to amp. */
export const isId = (text: string): boolean => UUID.test(text);

/** The arguments for one question. An id that isn't a UUID is refused, so it can't be an option or an alias. */
export function argv(ask: Ask): string[] {
  if ("id" in ask && !isId(ask.id)) {
    throw new Error("A connection id from Amp doesn't have the expected form.");
  }
  if (ask.do === "usage") return ["--no-color", "usage"];
  const connections = ["--no-color", "config", "model-providers"];
  const where = "scope" in ask && ask.scope === "workspace"
    ? ["--workspace"]
    : [];
  switch (ask.do) {
    case "list":
      return [...connections, "list", "--json", ...where];
    case "show":
      return [...connections, "show", ...where, ask.id];
    case "test":
      return [...connections, "test", ask.id];
    case "turn":
      return ask.state === "on"
        ? [...connections, "activate", ask.id]
        : [...connections, "deactivate", "--yes", ask.id];
  }
}

/** The variables amp gets: where things are, how to reach the network, and who is signed in. */
const PASSED =
  /^(PATH|HOME|USER|LOGNAME|LANG|LC_.+|TMPDIR|XDG_.+|SystemRoot|USERPROFILE|APPDATA|LOCALAPPDATA|AMP_API_KEY|AMP_URL|SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS|(https?|no|all)_proxy|(HTTPS?|NO|ALL)_PROXY)$/;

/** The environment amp gets. The thread variables of a session around this run are left out. */
export function childEnv(user: Record<string, string>): Record<string, string> {
  return {
    ...Object.fromEntries(
      Object.entries(user).filter(([name]) => PASSED.test(name)),
    ),
    NO_COLOR: "1",
    AMP_SKIP_UPDATE_CHECK: "1",
  };
}

/** Everything a stream gives, until it ends or `stop` is called. */
function collect(stream: ReadableStream<Uint8Array<ArrayBuffer>>) {
  const reader = stream.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const text = (async () => {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return await new Blob(chunks).text();
      chunks.push(value);
    }
  })();
  return { text, stop: () => reader.cancel() };
}

/** Run amp with no input, and stop it at its limit or when the run is cancelled. */
export async function runAmp(
  args: string[],
  env: Record<string, string>,
  limitMs: number,
  signal?: AbortSignal,
): Promise<Done> {
  const none = { code: -1, stdout: "", stderr: "" };
  if (signal?.aborted) return { ...none, failure: "stopped" };
  let child: Deno.ChildProcess;
  try {
    // swamp-quality-ignore deno-command: asking the signed-in amp CLI about its connections is this extension's purpose; the arguments are an array built from a fixed set, never a shell
    child = new Deno.Command("amp", {
      args,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
      clearEnv: true,
      env,
      // In a process group of its own, so that its children can be stopped too.
      detached: true,
    }).spawn();
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      return { ...none, failure: "missing" };
    }
    throw error;
  }
  const out = collect(child.stdout);
  const err = collect(child.stderr);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel = () => {};
  const limit = new Promise<"timeout" | "stopped">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), limitMs);
    cancel = () => resolve("stopped");
    signal?.addEventListener("abort", cancel, { once: true });
  });
  const ended = await Promise.race([
    Promise.all([child.status, out.text, err.text]),
    limit,
  ]);
  clearTimeout(timer);
  signal?.removeEventListener("abort", cancel);
  if (typeof ended !== "string") {
    const [{ code }, stdout, stderr] = ended;
    return { code, stdout, stderr, failure: null };
  }
  // A child of amp may hold the pipes open, so they are let go of, not waited for.
  await Promise.all([out.stop(), err.stop()]);
  stopGroup(child.pid, "SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 300));
  stopGroup(child.pid, "SIGKILL");
  await child.status;
  return { ...none, failure: ended };
}

/** Signal the amp started here and every child in its process group. */
function stopGroup(pid: number, signal: Deno.Signal): void {
  try {
    Deno.kill(-pid, signal);
  } catch (error) {
    // None of them is left.
    if (error instanceof Deno.errors.NotCapable) throw error;
  }
}

/** The real amp CLI from the PATH, with its own sign-in. */
export const realAmp: Amp = (ask, signal) =>
  runAmp(argv(ask), childEnv(Deno.env.toObject()), LIMIT_MS, signal);

/** Why amp gave no answer, in our words: its own could hold an address or an id. */
export function whyNot(done: Done): string {
  if (done.failure === "timeout") return "amp gave no answer in time";
  if (done.failure === "missing") return "the amp CLI isn't installed";
  if (done.failure === "stopped") return "the run was cancelled";
  return done.code === 0
    ? "amp's answer isn't in the form this version reads"
    : `amp ended with exit code ${done.code}`;
}

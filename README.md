# Check and switch Amp model-provider connections

List Amp's model-provider connections, test whether each provider accepts its credential, and say which connection would serve a named model and whether Amp credits could be used; and, only when a run names one connection and on or off, make that one change and read it back, without calling a model.

## For the user

Ask **"amp model routing"** through puddlerouter. It answers from the latest
listing, without calling a model or asking Amp again:

```text
Amp model routing, personal connections, read 2026-12-22 21:40 UTC
- 0 First (Claude subscription): on, paused by Amp; credential accepted
- 1 Second (Claude subscription): on; credential accepted
- 2 Router (OpenRouter): off; credential not tested (Amp's check may call a model)
Claude models: Second (Claude subscription, personal). Amp credits: not on its own; Amp offers credits when the subscription reaches its limit.
```

If nothing has been listed yet, the answer is "No model routing has been read
yet."

## Set it up

You need the amp CLI, signed in, on the PATH. In your swamp repo:

```bash
swamp extension pull @puddleworks/amp-model-routing
swamp model create @puddleworks/amp-model-routing amp-model-routing-model
```

## Take a listing

```bash
swamp workflow run @puddleworks/amp-model-routing
swamp workflow run @puddleworks/amp-model-routing --input model=openai/some-model
```

| Input | What it does | Default |
|---|---|---|
| `scope` | `personal` or `workspace`: which connections to list and test. Both are always read to work out who serves a model. | `personal` |
| `model` | A model to look up besides the Claude models, as `provider/model`. | none |
| `test` | Check each connection's credential with its provider. | `true` |
| `connection` | The one personal connection to change, by id or exact name. | none |
| `state` | `on` or `off`, for that connection. | none |
| `allowCredits` | Turn a connection off even if Amp credits may pay for its models. | `false` |

## Turn one connection on or off

```bash
swamp workflow run @puddleworks/amp-model-routing --input connection=First --input state=off
```

- Nothing changes unless both `connection` and `state` are given.
- **Turning off is refused if it could leave the models to Amp credits:** when no
  other connection surely takes over, or the next one is paused, rejected or
  can't be tested. `allowCredits=true` does it anyway.
- Turning on is refused when Amp may turn off another connection of the same
  type to do it.
- The change is sent once, then the list is read back. If it doesn't show the
  change, or another connection changed too, the run fails and says so. It
  never tries again and never undoes anything.
- Each change is stored with its time, the connection, before and after. It is
  stored first, and sent 3 seconds later, so that a workflow run killed on the
  way still shows up as a change whose result isn't known.
- **Make changes with the workflow, as above.** If you run the model's `run`
  method directly and it is killed outright, swamp may keep no record of the
  change. Take a new listing to see what is on.

## What it can't tell

- **Whether your workspace blocks Amp-billed inference.** Amp doesn't show that
  outside a thread, so where nothing else serves a model the answer is "yes,
  unless the workspace blocks" it. This extension never changes that setting.
- **Every credential.** It only tests the types whose check is known to call no
  model: Claude subscriptions, Anthropic keys, GitHub Copilot and OpenCode Go.
  Others, such as ChatGPT, show "not tested".
- **Workspace connections can't be switched,** as the amp CLI has no option for
  it.
- **What a type serves without a model mapping** is known for Claude
  subscriptions, Anthropic keys and OpenAI keys. If another type comes first and
  might serve the model, the answer is "can't be told" and names it.
- Pauses come from the text of `amp usage`. If Amp rewords it, or a limit has
  nothing left but no pause is shown yet, the answer says
  the pause couldn't be read. An Enterprise workspace that forbids personal
  connections isn't noticed.

## What it reads, stores and changes

- It runs one program, the `amp` CLI with your own sign-in, for at most 30
  seconds a command: `config model-providers` with `list`, `show`, `test`,
  `activate` and `deactivate`, and `usage`. It starts no thread.
- A test makes Amp send the connection's credential to its own provider.
- It stores the ids, names, types and states of your connections, and Amp's
  warnings about them. It never stores a credential, your account address, a
  model mapping or a provider's reply.

## For the builder

Spec: [where it was agreed](http://127.0.0.1:3002/requests/a4c981ee-5e00-4b6d-8aa8-4aba4d6c73ae), version 1, hash `e93a7f34aa7e4aa6d277c1f1e295a00a155b5d8226af64bd507432a6463b4bf4`.
See [CLAUDE.md](CLAUDE.md) for the bounded purpose and what is out of scope.

- Extension: `@puddleworks/amp-model-routing` in `extensions/models/amp_model_routing.ts`
- Entry point: workflow `@puddleworks/amp-model-routing` in
  `workflows/workflow-amp-model-routing.yaml`
- Recipe: `workflows/workflow-amp-model-routing-recipe.yaml`

Both workflows use the model instance `amp-model-routing-model`.

The extension is labelled `effects-write`, because `run` can switch a
connection, so puddlerouter asks before it runs a recipe from it. The recipe
only calls `latest`, which reads. To have it answer at once, add that method to
`puddlerouter.yaml`:

```yaml
reads:
  - "@puddleworks/amp-model-routing latest"
```

Test it:

```bash
DENO=$(swamp doctor extensions --json | jq -r '.denoPath')
$DENO check extensions/models/amp_model_routing.ts
$DENO test --allow-read --allow-write --allow-run --allow-env extensions/models/
```

CI (`.github/workflows/ci.yml`) runs the tests and a publish dry run. The
dry run needs two repository secrets, `SWAMP_API_KEY` and
`SWAMP_SIGNIN_TOKEN`: `swamp auth token create` prints both.

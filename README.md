# Tavi

[Documentation](https://tavi-lang.vercel.app/docs/getting-started.html) · [Playground](https://tavi-lang.vercel.app/playground.html) · [Bytecode guide](https://tavi-lang.vercel.app/docs/bytecode.html) · [Native builds](https://tavi-lang.vercel.app/docs/native.html)

Tavi is a small programming language for rules and calculations you want to inspect. A pipeline transforms data one step at a time. Wrap it in `steps()` to keep the input and every intermediate result.

```tavi
let rewards = [40, 75, 35, 120]
let quest = steps(
  rewards
    |> scan(0, acc + it)
    |> map(1 + floor(it / 100))
)

show quest[1]  # Total XP after each quest
show quest[2]  # Player level after each quest
```
```text
[40, 115, 150, 270]
[1, 2, 2, 3]
```

If a player reaches the wrong level, inspect the XP totals first. Try two more rules in the guide. You can [calculate usage charges](docs/getting-started.md#calculate-usage-charges) for a service or [replay a stamina meter](docs/getting-started.md#replay-a-stamina-meter) after each action in a game.

## Try it

**Browser** — [Open the playground](https://tavi-lang.vercel.app/playground.html) or download [playground.html](playground.html) for offline use. Choose `level-up.tavi` from the filename menu, press **Run**, then select a pipeline stage to see its output. Use the **Engine** menu below the editor to run the same script with the bytecode engine.

**Terminal** — Clone [FrontTribe/tavi](https://github.com/FrontTribe/tavi) and run the examples with Node.js 18 or later. No dependency installation is needed.

```sh
git clone https://github.com/FrontTribe/tavi.git
cd tavi
node cli.cjs examples/level-up.tavi
node cli.cjs --engine bytecode --trace examples/level-up.tavi
node cli.cjs --disassemble examples/level-up.tavi
node cli.cjs -e '1..5 |> sum'
```

The first two runs print `[1, 2, 2, 3]`. Tracing also prints the running XP and level values to standard error. Disassembly lists the instructions without running them. Run `node cli.cjs` alone for an interactive prompt and use `.exit` to quit.

**Native executable** — With a Rust toolchain installed, compile the same script and run it independently of Node.js. Use a fresh output path.

```sh
node cli.cjs build examples/level-up.tavi -o ./level-up
./level-up
```

The executable prints `[1, 2, 2, 3]`. Read the [native guide](docs/native.md) for toolchain requirements, compatibility and source inspection.

## Learn Tavi

| I want to… | Start here |
| --- | --- |
| Write a script and debug it | [First program](docs/getting-started.md) · [Examples](examples/) |
| Look up a rule or a function | [Language reference](docs/reference.md) · [Built-ins](docs/builtins.md) |
| Use Tavi inside an app or game | [Node.js embedding guide](docs/embedding.md) |
| Reuse compiled instructions in JavaScript | [Bytecode guide](docs/bytecode.md) |
| Process files or run a local HTTP scoreboard | [Applications](docs/applications.md) |
| Build a standalone executable or inspect Rust source | [Native compiler](docs/native.md) |
| Give a coding agent context | [Compact guide](docs/agents.md) |
| Build an editor or parser | [Grammar](docs/grammar.ebnf) · [Generated language metadata](docs/language.json) |
| Change the language | [Contributing](CONTRIBUTING.md) · [Roadmap](docs/roadmap.md) |

## What works today

[Play Dusk Runner](https://tavi-lang.vercel.app/game.html) or read the [flight program](game/flight.tavi). The browser sends new data to the same compiled Tavi rule at every tick.

Tavi 0.9.0 supports immutable records, typed collections and [file imports](docs/modules.md). Check the [migration note](docs/reference.md#names-and-scope) if an older script uses the new names. The default `tree` engine evaluates the syntax tree directly. The `bytecode` engine compiles that tree to instructions for Tavi's virtual machine. Both engines run in JavaScript and support the same pipeline inspection tools.

The experimental native compiler generates Rust and calls `rustc` to produce a standalone executable. It can [combine compatible pipeline stages](docs/native.md#how-native-pipelines-run) into one loop and avoid building intermediate lists. In 0.5 it can also recognize [regular sequences inside a function](docs/native.md#total-rewards-up-to-a-cap) and [calculate groups of remainders](docs/native.md#count-landings-on-a-circular-track). Rebuild existing scripts to use these optimizations. No syntax changes or extra flags are needed.

Native executables read their data from the script. A host app handles input, storage, graphics, audio and networking. Programs run synchronously with [size and execution limits](docs/reference.md#errors-and-limits). Measure your own workload before choosing an engine for a time-critical loop.

## Development

```sh
node build.cjs
node site/build.cjs
npm test
```

The first build updates the offline playground and language metadata. The second writes the static website to `dist/`. Serve that directory with a static HTTP server to preview the site. Tests cover the JavaScript engines, native builds, the CLI, documentation examples, relative links and generated files. Install Rust to exercise native executables.

## License

[MIT](LICENSE)

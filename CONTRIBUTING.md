# Contributing to Tavi

Start with Git and Node.js 18 or later. Clone the [Tavi repository](https://github.com/FrontTribe/tavi) and run the checks from its root. No package installation is required.

```sh
git clone https://github.com/FrontTribe/tavi.git
cd tavi
node build.cjs
node site/build.cjs
npm test
```

In 0.2.0 the tree interpreter remains the default. Run `node cli.cjs --engine bytecode --trace examples/level-up.tavi` to try the [bytecode engine](docs/bytecode.md). Use `node cli.cjs --disassemble examples/level-up.tavi` to inspect its instructions.

## Where changes belong

| File | Purpose |
| --- | --- |
| [tavi.cjs](tavi.cjs) | Language runtime, engine selection and metadata tables |
| [bytecode.cjs](bytecode.cjs) | Compiler, virtual machine and disassembler |
| [cli.cjs](cli.cjs) | File runner, prompt, tracing, disassembly and diagnostics |
| [web/](web/) | Source template, CSS and browser controls |
| [examples/](examples/) | Programs included in the offline playground |
| [test.cjs](test.cjs) and [bytecode.test.cjs](bytecode.test.cjs) | Language behavior and agreement between engines |
| [cli-engine.test.cjs](cli-engine.test.cjs) and [docs.test.cjs](docs.test.cjs) | CLI and documentation checks |
| [build.cjs](build.cjs) | Generates the playground and language metadata |
| [site/](site/) | Generates the static site in `dist/` |

## Change a language rule

1. Show the smallest program that motivates the change. State its intended output and what happens on invalid or empty input.
2. Add a test that would catch the old behavior. For evaluation changes, compare `run` and `prepare` on both engines and the callable returned by `compile`. Check values, output, traces, error positions and limits.
3. Update the [reference](docs/reference.md), [grammar](docs/grammar.ebnf), [built-ins](docs/builtins.md) and [agent guide](docs/agents.md) wherever the change applies. Keep proposals in the [roadmap](docs/roadmap.md).
4. Write complete examples inside fenced blocks tagged `tavi`. Immediately follow each with a fenced `text` block containing the exact printed lines. The tests execute them. Include a matching example in the playground if it makes the feature easier to explore.
5. Run both builds and the tests above. Commit `playground.html` and `docs/language.json` with their sources. For browser changes, open the offline playground and run an example with both engines. For site changes, preview `dist/` with a static HTTP server.

For performance changes, describe the workload, input size, machine, versions, warm-up, sampling method, and how outputs were checked. Separate source parsing, execution and host I/O. Include any tradeoff in memory use, error reporting or tracing.

## Report a bug

Include the smallest failing script, expected and actual output, the selected engine, the Tavi version from `node cli.cjs --version`, and your Node or browser version. Remove credentials and private data from scripts and traces before sharing them.

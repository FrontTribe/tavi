# Contributing to Tavi

Start with Git and Node.js 18 or later. Clone the [Tavi repository](https://github.com/FrontTribe/tavi) and run the checks from its root. No npm package installation is required. Install a Rust toolchain with a linker to run native executable tests. We recommend Rust 1.75 or later.

```sh
git clone https://github.com/FrontTribe/tavi.git
cd tavi
node build.cjs
node site/build.cjs
npm test
```

The tree interpreter remains the default. Run `node cli.cjs --engine bytecode --trace examples/level-up.tavi` to try the [bytecode engine](docs/bytecode.md). Use `node cli.cjs --disassemble examples/level-up.tavi` to inspect its instructions. Follow the [native build guide](docs/native.md) to compile the same example and compare the output.

## Where changes belong

| File | Purpose |
| --- | --- |
| [tavi.cjs](tavi.cjs) | Language runtime, engine selection and metadata tables |
| [bytecode.cjs](bytecode.cjs) | Compiler, virtual machine and disassembler |
| [native.cjs](native.cjs) | Rust source generation and native build driver |
| [native/fusion.cjs](native/fusion.cjs) and [native/linear.cjs](native/linear.cjs) | Checks for exact integer calculations, loop fusion, sums of regular sequences and grouped remainders |
| [native/strings.cjs](native/strings.cjs) and [native/strings.rs](native/strings.rs) | Text formatting and joins over integer ranges |
| [native/runtime.rs](native/runtime.rs) and [native/numeric.rs](native/numeric.rs) | Runtime checks, values and numeric pipeline operations |
| [cli.cjs](cli.cjs) | File runner, build command, prompt, tracing, disassembly and diagnostics |
| [web/](web/) | Source template, CSS and browser controls |
| [examples/](examples/) | Programs included in the offline playground |
| [test.cjs](test.cjs) and [bytecode.test.cjs](bytecode.test.cjs) | Language behavior and agreement between engines |
| [native.test.cjs](native.test.cjs) | Native builds, documented programs, diagnostics and resource limits |
| [cli-engine.test.cjs](cli-engine.test.cjs) and [docs.test.cjs](docs.test.cjs) | CLI and documentation checks |
| [build.cjs](build.cjs) | Generates the playground and language metadata |
| [site/](site/) | Generates the static site in `dist/` |

## Change a language rule

1. Show the smallest program that motivates the change. State its intended output and what happens on invalid or empty input.
2. Add a test that would catch the old behavior. For evaluation changes, compare `run` and `prepare` on both engines and the callable returned by `compile`. Check values, output, traces, error positions and limits. Compare native results and errors with the tree engine. Include a regression test when native output differs.
3. Update the [reference](docs/reference.md), [grammar](docs/grammar.ebnf), [built-ins](docs/builtins.md) and [agent guide](docs/agents.md) wherever the change applies. Keep proposals in the [roadmap](docs/roadmap.md).
4. Write complete examples inside fenced blocks tagged `tavi`. Immediately follow each with a fenced `text` block containing the exact printed lines. The tests execute them. Include a matching example in the playground if it makes the feature easier to explore.
5. Run both builds and the tests above. Commit `playground.html` and `docs/language.json` with their sources. For browser changes, open the offline playground and run an example with both engines. For site changes, preview `dist/` with a static HTTP server.

## Check an optimization

Start with a small program and its expected result. For [native pipelines](docs/native.md#how-native-pipelines-run), [compare the same script on all three targets](docs/native.md#check-an-optimized-calculation), inspect the generated Rust with `--emit-rust` and test both the optimized code and its fallback. Exercise descending ranges, an empty filter result, numeric boundaries and `steps`. Include a case where moving an operation across stages could change which error appears first.

Compare the previous and current builds on the same machine and inputs. Describe the workload, compiler options, tool versions, warm-up, sampling method and output checks. Separate parsing, compilation, startup, execution and host I/O. Report regressions alongside improvements and note any tradeoffs in memory use, diagnostics or tracing.

## Report a bug

Include the smallest failing script, expected and actual output, the selected engine, the Tavi version from `node cli.cjs --version`, and your Node or browser version. For a native build, include your operating system, CPU architecture and `rustc --version`. Remove credentials and private data from scripts and traces before sharing them.

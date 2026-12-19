# Working on Tavi

Read [the compact language guide](docs/agents.md) before generating Tavi code. For exact syntax use [the grammar](docs/grammar.ebnf) and [language metadata](docs/language.json). Tavi 0.2.0 keeps 0.1 syntax and adds a [bytecode engine](docs/bytecode.md). The [roadmap](docs/roadmap.md) describes proposals.

- Follow [the contribution guide](CONTRIBUTING.md). Keep implementation, tests and user-facing documentation together when behavior changes.
- Use `node cli.cjs -e '1..4 |> sum'` to check a small expression. Compare `node cli.cjs --trace file.tavi` with `node cli.cjs --engine bytecode --trace file.tavi` for execution changes. Inspect instructions with `node cli.cjs --disassemble file.tavi`.
- Edit the source files in `web/`, `tavi.cjs` and `bytecode.cjs`. Rebuild `playground.html` and `docs/language.json` with `node build.cjs`.
- For documentation or site changes, run `node site/build.cjs` to generate the static site in `dist/`. Edit the source guides and site templates directly.
- Run `npm test` before reporting completion. For browser changes, also open the built playground offline and run an example with both engines.

# Tavi 0.9.0 for coding agents

Tavi is an expression language. Generate plain UTF-8 `.tavi` source. A script prints only through `show`. Run with `node cli.cjs file.tavi`, or add `--trace` to see intermediate values on stderr. Errors include a one-based line and column.

The default engine is `tree`. Use `--engine bytecode` to run the same source on the virtual machine. Use `--disassemble` for an instruction listing without execution. Both engines support tracing. See the [bytecode guide](bytecode.md).

For a standalone executable, use `node cli.cjs build file.tavi -o ./app` with Rust installed and a fresh output path. Use `--emit-rust` with `-o ./app.rs` to inspect generated source. The [native compiler](native.md) is experimental and [optimizes eligible pipelines](native.md#how-native-pipelines-run) automatically. Only build trusted programs. Write ordinary Tavi and use `steps` when you need intermediate values. [Compare the original script with the tree engine](native.md#check-an-optimized-calculation) before distributing a build.

## Syntax in one program

```tavi
# Convert a list of point changes into running scores.
fn clamp(x) = if x < 0 then 0 else x
let scores = [8, -10, 4, 3]
  |> scan(0, clamp(acc + it))
show scores
show scores |> keep(it > 0) |> sum
show scores[1]
```
```text
[8, 0, 4, 7]
19
0
```

- Statements are `let name = expr`, `fn name(a, b) = expr`, `show expr`, or an expression. One per line. Comments start with `#`. Names are case-sensitive ASCII letters, digits and underscores, with no initial digit. Globals bind once. A function has a single expression body, sees parameters and globals, and can recurse.
- Values are finite numbers, booleans `true` and `false`, quoted strings, lists, records and `null`. Use `[]` for an empty list and `{}` for an empty record. Index lists from zero. Negative or missing indexes raise errors. Ranges include both ends, so `3..1` is `[3, 2, 1]`.
- Use `{hp: 10, "display name": "Kai"}` for a dictionary. Read `p.hp` or `p["display name"]`. Missing keys raise errors. Guard access with `has(p, key)`. Use `put(p, key, value)` to return a new record. `keys(p)` returns sorted text keys.
- Declare `record Player(hp: Number)` before `let team: [Player] = [Player(10)]`. Check parameters with `fn alive(p: Player) = p.hp > 0`. Types are checked at runtime. Use `Number`, `Text`, `Bool`, `Null`, `List`, `Record`, a declared record name or a list of any of these in brackets. Named records require exactly the declared fields.
- Write `if condition then a else b` with both branches. Only the chosen branch runs. Conditions require booleans. Use `and`, `or`, `not`, `==`, `!=`, `<`, `<=`, `>`, `>=`. Equality compares nested values. Ordering is numeric.
- Use `+ - * / %` for numbers. Division can produce fractions. Use `+` between two strings or two lists to concatenate. Convert explicitly with `text(value)`. Printed strings are unquoted except inside lists. Lists print with a comma and space between values.
- `x |> f(y)` calls `f(x, y)`. `x |> f` calls `f(x)`. The pipe binds more loosely than arithmetic and comparisons. Parenthesize a pipeline inside a larger expression. A new line can start with `|>`.
- `map(xs, expr)` transforms each item. `keep(xs, test)` keeps items whose test returns true. In both, `it` is the item and `index` starts at zero. Supply a body expression such as `xs |> map(double(it))`. Functions cannot be passed as values.
- `fold(xs, seed, expr)` updates `acc` once per item using `it` and `index`, then returns the final accumulator. `scan` has the same arguments and returns a list of updated values, excluding the seed. Empty input returns the seed for `fold` and `[]` for `scan`.
- `steps(xs |> reverse |> sum)` returns a list containing the original input and each outer stage result. Nested stages are omitted. Pass the pipeline expression directly.

## Remaining built-ins

| Domain | Available names and arguments |
| --- | --- |
| Lists | `sum(xs)`, `min(xs)`, `max(xs)`, `sort(xs)` ascending numeric, `reverse(xs)`, `take(xs, n)`, `drop(xs, n)`, `join(xs, separator)` |
| Strings | `text(x)`, `upper(s)`, `lower(s)`, `len(s)`. Length counts Unicode code points. `len(xs)` also counts list items. |
| Numbers | `abs(x)`, `round(x)`, `floor(x)`, `ceil(x)`, `sqrt(x)`, `sin(x)`, `cos(x)` and the constant `pi` |

`sum([])` is zero. Guard empty lists before indexing, `min` or `max`. Lists and records hold at most 10,000 entries. Bindings are immutable. Test an empty case and a boundary case before returning code.

## Project files

Run `node cli.cjs check --json main.tavi` for structured diagnostics. Pass `--input` when the host supplies data. Use `fmt --check` to check layout, `debug --json` to inspect a recorded run and `test` to compare both engines on files ending in `.test.tavi`. See [developer tools](tooling.md) and [local packages](packages.md).

Start a file with `import "./items.tavi"` on its own line. Imported files contain declarations only. Use `node cli.cjs projects/inventory/main.tavi` to run the [inventory example](modules.md). Use `compile(source)({input: data})` to pass a new JSON value to the same compiled rule on each call.

Use `node cli.cjs --input data.json --json file.tavi` for JSON jobs. Use `build file.tavi --input-json --json -o app` for a native command with JSON streams. See the [application guide](applications.md) for a loopback HTTP example and a bounded tool runner.

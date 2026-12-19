# Build a native executable

Turn a trusted Tavi script into a command you can run without Node.js or Rust installed. Tavi generates Rust source and calls `rustc` to compile it for your operating system and CPU architecture.

## Build and run

Use Node.js 18 or later and a working Rust toolchain with a linker. We recommend Rust 1.75 or later. Run these commands from the root of the [Tavi repository](https://github.com/FrontTribe/tavi) in a Unix shell.

```sh
node --version
rustc --version
node cli.cjs build examples/level-up.tavi -o ./level-up
./level-up
```

The [quest example](../examples/level-up.tavi) prints `[1, 2, 2, 3]`. Compare it with `node cli.cjs examples/level-up.tavi` to check the result before distributing the executable.

The `-o` option names the output file. Choose a new path for each build. Tavi refuses to overwrite an existing file. The executable contains the program and its data. Rebuild when you edit the script. Tavi uses the default CPU features of the Rust host target. Build separately for each platform you plan to support.

## Read and write JSON from a native command

A script can read one JSON document through the global `input`. Save the following source as `points.tavi`.

```
record Player(hp: Number)
let team: [Player] = input.players
{total: team |> map(it.hp) |> sum}
```

Build once, then supply new data on each invocation.

```sh
node cli.cjs build points.tavi --input-json --json -o ./points
printf '%s\n' '{"players":[{"hp":8},{"hp":4}]}' | ./points
```

The result is `{"total": 12}`. The executable runs without Node.js, a Rust installation or third-party libraries.

- `--input-json` reads a single UTF-8 JSON document from standard input through EOF. The input may be any JSON value. A script that already defines `input` keeps its local definition. Supply valid JSON even when the script ignores the value.
- `--json` writes exactly one JSON value for the last statement. A final function declaration or empty script gives `null`. A final text value includes quotes. Earlier `show` statements still evaluate and count toward the output limit. Their lines stay out of JSON output.
- The flags work independently. Without `--input-json` the command reads no input. Without `--json` the command writes each `show` line as usual. With the Node build API, set the corresponding `jsonInput` and `jsonOutput` boolean options on `buildNative` or `emitRust`.
- Input is limited to 1 MiB (1,048,576 bytes), including whitespace. Use valid Unicode scalar values and finite numbers. The final occurrence of a duplicate key wins. The parser enforces 64 container levels and 10,000 entries per container while reading, including in an overwritten value. The ordinary text, expanded-data and execution limits apply on import.
- Failed runs exit with status 1, send diagnostics to standard error and leave standard output empty. With `--json`, standard error contains one JSON object. Its `code` is `INPUT` for invalid standard input or `T100` for a language error. Language errors also report the original file's basename, line and column. Without `--json`, diagnostics use plain text.

The JSON reader is included only in commands built with `--input-json`. Library mode keeps the existing numeric input parameter and has no access to the command's standard streams.

## Choose a target

| Goal | Use |
| --- | --- |
| Try a rule or debug a script | Run the [tree interpreter](getting-started.md#run-scripts-in-a-terminal) with `--trace`. |
| Call the same program many times inside Node.js | Keep a [compiled bytecode program](bytecode.md#compile-once-and-reuse) in memory. |
| Distribute a fixed calculation as a command | Build a native executable and test it on the target system. |

## Make the result visible

In the default mode an executable prints only what you pass to `show`. By default it takes its data from the script. Enable [JSON streams](#read-and-write-json-from-a-native-command) to process new data without rebuilding.

Save this example as `totals.tavi` to inspect a calculation inside the executable.

```tavi
let totals = steps([12, 8, 15] |> keep(it >= 10) |> sum)
show totals[1]
show totals[2]
```
```text
[12, 15]
27
```

```sh
node cli.cjs build totals.tavi -o ./totals
./totals
```

The first line shows which values passed the filter. The second shows the total. For a trace of every stage, run `node cli.cjs --engine bytecode --trace totals.tavi` before building. Native executables do not provide a `--trace` option.

## Inspect the generated Rust

Use `--emit-rust` to write a self-contained source file without invoking the Rust compiler. This step only needs Node.js.

```sh
node cli.cjs build examples/level-up.tavi --emit-rust -o ./level-up.rs
```

The file contains the program and Tavi's native runtime. It uses the Rust standard library and needs no Cargo project or third-party crates. To compile the file yourself, use the same Rust edition and optimization settings as the Tavi CLI.

```sh
rustc --edition=2021 -C opt-level=3 -C codegen-units=1 ./level-up.rs -o ./level-up-manual
./level-up-manual
```

The compiler turns the parsed expressions into Rust functions, branches and loops. The generated Rust is an implementation detail. Keep the `.tavi` file as the source you edit and review.

## How native pipelines run

The native compiler can combine several stages into one loop, a technique called **loop fusion**. For some regular sequences, it can also compute a total using a formula. These optimizations run automatically when you build a script. Rebuild an older executable to use them.

### Sum a regular sequence

Consider the [even squares example](../examples/squares.tavi).

```tavi
let total = 1..10
  |> keep(it % 2 == 0)
  |> map(it * it)
  |> sum

show total
```
```text
220
```

The filter keeps 2, 4, 6, 8 and 10. Squaring those numbers gives 4, 16, 36, 64 and 100. Their sum is 220.

The compiler knows that the retained numbers are evenly spaced and the mapping is quadratic. It can calculate the sum from the number of terms and the first three squares. This also works for some constant and linear mappings. Shorter sequences use only the terms present, and an empty sequence sums to zero.

To inspect this example, run the following command and search `squares.rs` for `// Exact polynomial series`. The comment marks the calculation inside the generated program.

```sh
node cli.cjs build examples/squares.tavi --emit-rust -o ./squares.rs
```

### Total rewards up to a cap

Suppose a game awards 12 coins for the first wave and two more for each successive wave, up to 20 coins per wave.

```tavi
fn reward(wave) = if wave <= 5 then wave * 2 + 10 else 20
let waves = 5
show 1..waves |> map(reward(it)) |> sum
```
```text
80
```

The rewards are 12, 14, 16, 18 and 20. They increase by a fixed amount, so their total is the number of waves times the average of the first and last rewards. Here that gives `5 * (12 + 20) / 2`.

Tavi 0.5 can recognize this pattern through a function and a conditional. In the generated Rust, `// Affine prefix sum` marks the formula and its checks. Change `waves` to `6`. The sixth wave pays 20 again, so the formula no longer applies. The generated loop follows the rule for each wave and prints `100`.

### Combine stages in a loop

Other range pipelines can use a single loop with a running total or count. The compiler recognizes selected combinations of `keep`, `map` and additive `scan` stages followed by `sum` or `len`. It can use integer arithmetic when the result is exact under Tavi's [number rules](reference.md#values-and-type-rules).

The compiler looks for a complete pipeline on the right of a `let`, after `show` or as a standalone expression. It checks bounds for intermediate calculations and partial sums. It can use 32-bit integers for small values and wider integers for larger values or running totals. A fractional result or a potentially unsafe sum keeps the normal checked calculation.

Tavi 0.5 can also write mapped integers directly into the result list, including when a `scan` or `fold` consumes it. For some calculations of the form `floor(it * 7 / 11)`, it can replace division with a multiplication and a shift. This requires proof that the calculation gives the same integer at every possible input, including at the rounding boundaries.

### Track several values per turn

This script records the player's current score and best score together. Each turn produces a new pair.

```tavi
fn record(best, score) = [score, max([best, score])]
let history = [5, -2, 4, -1]
  |> scan([0, 0], record(acc[1], acc[0] + it))
show history
show history |> map(it[1])
```
```text
[[5, 5], [3, 5], [7, 7], [6, 7]]
[5, 5, 7, 7]
```

For rows of one to eight numbers, the compiler can store the values side by side and keep the same representation across short function calls. If the number or type of fields changes, Tavi can switch to general lists. You can still index, display and reuse the original values. A read such as `history[2]` can borrow the list, while `sort` and `reverse` preserve the original order in the named input.

### Count landings on a circular track

A token starts on tile 0 and moves 23 tiles per turn around a track numbered 0 through 100. How often does it land on tiles 0 through 9 in the first 99 turns?

```tavi
let turns = 99
show 1..turns
  |> map(it * 23 % 101)
  |> keep(it < 10)
  |> len
```
```text
9
```

The remainder operator `%` wraps the position around the track. Each position depends only on the turn number. For calculations like this, Tavi 0.5 can process the remainders in groups. Here the generated loop handles three groups of 32 turns and then the remaining three turns individually. Look for `// Modular induction variables` in the emitted Rust.

The positions repeat after 101 turns. Suppose the tile number is the reward, and you want to add the running scores across many turns. For a repeating reward sequence followed by an additive `scan`, Tavi can calculate the running scores for one cycle starting at zero. It then adds the score at the start of each cycle to those values. Any remaining turns run individually. Later stages still see the original turn index.

### Select part of a sorted range

If you need just the sum of the highest or lowest scores, the compiler can skip a full sort. For a small range of possible scores, it can count how many times each score occurs. For a wider range, it can partition the list to isolate the requested values.

```tavi
show 1..13
  |> map(it * 3 % 7)
  |> sort
  |> reverse
  |> take(3)
  |> sum
```
```text
17
```

The highest score, 6, appears twice. Both copies count toward the top three, so the total is `6 + 6 + 5`. Returning the scores themselves or inspecting the stages with `steps` still gives the full ordering required by the script.

Here the first seven turns visit each score exactly once. Tavi can add one occurrence to every score in a single step and count only the six remaining turns individually. This shortcut requires a complete cycle that visits every score. For example, a stride of 2 around a track of 6 tiles visits only three tiles, so the compiler keeps the ordinary counting loop.

### Format and join labels

For some text pipelines the compiler can write a single string as it visits the range. This example formats three gate numbers and inserts a separator between them.

```tavi
show 1..3 |> map(upper("gate-" + text(it))) |> join(" / ")
```
```text
GATE-1 / GATE-2 / GATE-3
```

This optimization handles a literal separator and selected combinations of string literals, `text(it)`, `text(index)` and `+`. It can apply `upper` or `lower` to ASCII text. Other case conversions use the ordinary Unicode implementation.

### Process a table of numbers

A series of small numeric rows can represent events from a game or an application. This example collects the identifiers of active sensors in arrival order.

```tavi
let readings = 1..6 |> map([it, it % 3])
show readings |> keep(it[1] > 0) |> map(it[0]) |> join(",")
```
```text
1,2,4,5
```

For eligible scripts with a final text result, the native compiler can combine integer operations, filters, running totals and formatting. A filter may check a block of candidates together and read the matching positions in their original order. A sort used only for indexed lookups can count the occurrences of each possible value and use cumulative counts to recover a rank.

The generated program checks the range of its inputs, intermediate values and budget. If a check fails it discards the temporary state and runs the ordinary program from the beginning. Earlier output would make a retry observable, so this optimization only accepts declarations before the final expression or `show`.

### Preserve errors and intermediate results

The generated Rust can include both an optimized calculation and a fallback that evaluates separate stages. The fallback handles cases where the optimized code cannot guarantee the same result, error order or [work limits](reference.md#errors-and-limits). Even a calculation that uses a formula remains subject to the same range and execution limits.

Use `steps` to request every intermediate list explicitly. This shorter example shows the values in the order the program sees them.

```tavi
show steps(1..4 |> keep(it % 2 == 0) |> map(it * it) |> sum)
```
```text
[[1, 2, 3, 4], [2, 4], [4, 16], 20]
```

## Check an optimized calculation

Use the tree interpreter as a reference. It evaluates each stage separately. The following commands run the same script three ways and compare the printed results. They use a fresh directory so each build has an unused output path.

```sh
check=$(mktemp -d) &&
  node cli.cjs --engine tree examples/squares.tavi > "$check/tree.txt" &&
  node cli.cjs --engine bytecode examples/squares.tavi > "$check/bytecode.txt" &&
  node cli.cjs build examples/squares.tavi -o "$check/squares" &&
  "$check/squares" > "$check/native.txt" &&
  diff -u "$check/tree.txt" "$check/bytecode.txt" &&
  diff -u "$check/tree.txt" "$check/native.txt" &&
  cat "$check/native.txt"
```

Both comparisons should be silent and the final command should print `220`. To inspect which optimizations the compiler generated, [emit the Rust source](#inspect-the-generated-rust). A comment marking an optimization shows that the compiler included it. A runtime check can still choose the fallback.

For your own rule, repeat the comparison with inputs on either side of each threshold. If a result differs, use `--trace` on the tree engine to locate the first unexpected value. Adding `steps` can help explain that value, but it also asks the compiler to keep the intermediate results. Recheck the original script after debugging.

## Build from Node.js

The [native compiler module](../native.cjs) provides synchronous build functions. `emitRust(source)` returns Rust source as a string. `buildNative(source, outputPath)` invokes `rustc` and creates an executable at a fresh path.

```js
const { emitRust } = require('./native.cjs');

const rust = emitRust('show 6 * 7');
console.log(rust.includes('fn main')); // true
```

For example, call `buildNative('show 6 * 7', './answer')` after importing `buildNative` from the same module. Run `./answer` to print `42`. Keep compilation outside a request handler or game loop. If the application needs a value or trace in memory, use the [Node.js runtime](embedding.md).

## Check a build

| Symptom | What to check |
| --- | --- |
| The shell cannot find `rustc` | Install the Rust toolchain and confirm `rustc --version` works in the shell that launches Tavi. |
| Linking fails | Check the platform linker and development tools. Try the manual compile command above for the full compiler diagnostic. |
| The destination already exists | Choose a fresh name with `-o`, such as `./level-up-v2`. |
| The filesystem cannot create a hard link | Build on a local disk that supports hard links, then copy the executable to the destination. |
| The executable prints nothing | Add `show` to the expression you want to print and rebuild. |
| Results differ across targets | Check the same script with the tree engine and compare values at the first differing stage using `steps`. |

A successful build checks syntax. An expression such as `show 1 / 0` can still fail when the executable runs. Use the reported Tavi line and column to find the expression in the original script.

## Compatibility and safety

Native compilation is experimental in Tavi 0.9.0. All targets share the parser. Floating-point math can differ in the last digits, and a few decimal values can print differently even when they round back to the same number. Unicode case conversion depends on the tables used by JavaScript and Rust. Test the inputs that matter to your application on each target.

Only compile and run scripts you trust. The [language limits](reference.md#errors-and-limits) bound evaluation work. They do not sandbox the compiler, limit its memory use or impose a deadline. Generated source and executables can contain data from the original script.

When comparing performance, measure compilation, process startup and repeated calculations separately. Compare the same outputs and input sizes with a [reused bytecode program](bytecode.md#compile-once-and-reuse). A short command can spend more time starting a process than computing the result.

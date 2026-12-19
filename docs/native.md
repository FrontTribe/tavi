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

## Choose a target

| Goal | Use |
| --- | --- |
| Try a rule or debug a script | Run the [tree interpreter](getting-started.md#run-scripts-in-a-terminal) with `--trace`. |
| Call the same program many times inside Node.js | Keep a [compiled bytecode program](bytecode.md#compile-once-and-reuse) in memory. |
| Distribute a fixed calculation as a command | Build a native executable and test it on the target system. |

## Make the result visible

An executable prints only what you pass to `show`. It takes its data from the script. It has no Tavi interface for reading arguments or standard input.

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

Tavi 0.4 can combine several stages into one loop, a technique called **loop fusion**. For some regular sequences, it can also compute a total using a formula. These optimizations run automatically when you build a script. Rebuild an older executable to use them.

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

### Combine stages in a loop

Other range pipelines can use a single loop with a running total or count. The compiler recognizes selected combinations of `keep`, `map` and additive `scan` stages followed by `sum` or `len`. It can use integer arithmetic when the result is exact under Tavi's [number rules](reference.md#values-and-type-rules).

The compiler looks for a complete pipeline on the right of a `let`, after `show` or as a standalone expression. It checks bounds for intermediate calculations and partial sums. It can use 32-bit integers for small values and wider integers for larger values or running totals. A fractional result or a potentially unsafe sum keeps the normal checked calculation.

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

### Format and join labels

For some text pipelines the compiler can write a single string as it visits the range. This example formats three gate numbers and inserts a separator between them.

```tavi
show 1..3 |> map(upper("gate-" + text(it))) |> join(" / ")
```
```text
GATE-1 / GATE-2 / GATE-3
```

This optimization handles a literal separator and selected combinations of string literals, `text(it)`, `text(index)` and `+`. It can apply `upper` or `lower` to ASCII text. Other case conversions use the ordinary Unicode implementation.

### Preserve errors and intermediate results

The generated Rust can include both an optimized calculation and a fallback that evaluates separate stages. The fallback handles cases where the optimized code cannot guarantee the same result, error order or [work limits](reference.md#errors-and-limits). Even a calculation that uses a formula remains subject to the same range and execution limits.

Use `steps` to request every intermediate list explicitly. This shorter example shows the values in the order the program sees them.

```tavi
show steps(1..4 |> keep(it % 2 == 0) |> map(it * it) |> sum)
```
```text
[[1, 2, 3, 4], [2, 4], [4, 16], 20]
```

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

Native compilation is experimental in Tavi 0.4.0. All targets share the parser. Floating-point math can differ in the last digits, and a few decimal values can print differently even when they round back to the same number. Unicode case conversion depends on the tables used by JavaScript and Rust. Test the inputs that matter to your application on each target.

Only compile and run scripts you trust. The [language limits](reference.md#errors-and-limits) bound evaluation work. They do not sandbox the compiler, limit its memory use or impose a deadline. Generated source and executables can contain data from the original script.

When comparing performance, measure compilation, process startup and repeated calculations separately. Compare the same outputs and input sizes with a [reused bytecode program](bytecode.md#compile-once-and-reuse). A short command can spend more time starting a process than computing the result.

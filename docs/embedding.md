# Embed Tavi in a Node.js app

Tavi ships as a [CommonJS module](../tavi.cjs) with no runtime dependencies. Save any JavaScript example as a `.cjs` file beside `tavi.cjs` and run it with Node.js 18 or later.

The module also exports a `language` object for tooling. The generated [language metadata](language.json) contains the same keywords, operator precedence, constant and built-in signatures plus the package version. Each built-in lists its full argument count, including any value supplied by a pipe.

## Send measurements to a rule

Suppose an app records screen load times in whole milliseconds. JavaScript collects the measurements and decides what to do with the result. Tavi counts how many loads exceeded 300 ms.

An application can pass a different value to a prepared program on each call. The name `input` is available only when the host supplies it. A top-level declaration of the same name takes precedence over the host for the entire program. This preserves existing scripts.

```js
const { compile } = require('./tavi.cjs');

const slow = compile('input |> keep(it > 300) |> len');
console.log(slow({ input: [120, 330, 300, 410, 195] }).value); // 2
console.log(slow({ input: [] }).value); // 0
```

Pass plain JSON data. Tavi accepts finite numbers, booleans, strings, null, arrays and plain objects. It rejects missing array elements, cycles, getters on enumerable properties and custom object prototypes. A returned record has a null prototype, so use `Object.hasOwn(value, key)` for membership. Tavi copies the data on entry and charges it against the execution budget. Never splice unchecked text into a program. Keep names, rules and operators under application control.

### Try a live game

[Play Dusk Runner](https://tavi-lang.vercel.app/game.html). Steer with the arrow keys, A and D, or a finger on the screen. Collect crystals and survive asteroid impacts. Press Space to pause or resume. The high score stays on this device when browser storage is available.

The [flight program](../game/flight.tavi) advances the game by one tick. The browser compiles it once, sends the previous state and controls at 60 ticks per second and draws the result. Inspect the flight rules below the game. To play offline, run `npm run build:site` and open `dist/game.html`.

## Choose an engine

`run(source)` uses the tree interpreter by default. Pass `{ engine: 'bytecode' }` to compile and execute the same source. Both engines support tracing and return the same result fields. For a standalone executable, use the separate [native build API](native.md#build-from-nodejs).

```js
const { run } = require('./tavi.cjs');

const source = '1..4 |> map(it * it) |> sum';
console.log(run(source, { engine: 'tree' }).value); // 30
const result = run(source, { engine: 'bytecode', trace: true });
console.log(result.value, result.trace.length); // 30 2
```

## Reuse a parsed program

Use `prepare(source)` when the source stays the same across runs. For example, a debugger can run a program once normally and again with tracing, sharing the parsed program.

```js
const { prepare } = require('./tavi.cjs');

const execute = prepare('let rewards = [40, 75]\nrewards |> sum', { engine: 'bytecode' });
console.log(execute().value); // 115
console.log(execute({ trace: true }).trace[0].name); // sum
```

`prepare` checks syntax once and selects the engine, defaulting to `tree`. Each call to `execute` starts with fresh bindings and can raise evaluation errors. Set tracing on each call. Pass new data with `execute({ input: measurements })`. Prepare again only when the source changes.

## Inspect compiled instructions

`compile(source)` returns a callable bytecode program. Its `disassemble()` method returns a human-readable instruction listing without running the script. Call the program itself to evaluate it.

```js
const { compile } = require('./tavi.cjs');

const program = compile('show 40 + 75');
const listing = program.disassemble();
console.log(listing.trim().length > 0); // true
console.log(program().output[0]); // 115
```

## Inspect a run

Each call runs synchronously with fresh bindings. Use `value` for the final statement's result. A final function definition or an empty program gives `undefined`. Use `lastKind` to distinguish `let`, `fn`, `show`, and `expr` statements.

| Field | What the host receives |
| --- | --- |
| `shown` | Original values passed to `show`, in order |
| `output` | One formatted string per `show` |
| `trace` | Completed pipeline stages when `{ trace: true }` is enabled. Otherwise an empty array. |
| `traceTruncated` | Whether the trace omitted stages after the first 200 |

Each trace entry has `name`, a display `label`, the `line` and `column` of the pipe operator, and the original `input` and `output` values. Nested stages appear as they complete. The exported `format(value)` converts a Tavi value to display text.

## Report errors at the source

Syntax and evaluation failures throw `LanguageError`. Its line and column are one-based. Columns count UTF-16 code units within the line. If your host prepends data declarations, include those lines in the displayed source or adjust the line numbers for your editor.

```js
const { run, format, LanguageError } = require('./tavi.cjs');

function inspect(source) {
  try {
    const result = run(source, { trace: true });
    for (const step of result.trace) {
      console.log(step.line, step.label, format(step.output));
    }
    return result.value;
  } catch (error) {
    if (!(error instanceof LanguageError)) throw error;
    console.error(`Line ${error.line}, column ${error.column}: ${error.message}`);
  }
}

inspect('let rewards = [40, 75]\nrewards |> sum'); // 2 sum 115
inspect('let xp = 115\nshow xp / 0'); // Line 2, column 9: Cannot divide by zero.
```

A failed run throws before returning a result. For a wrong answer that runs successfully, inspect the first trace entry whose output differs from your expectation.

## Set host limits

The interpreter limits source to 100,000 UTF-16 code units, individual strings to 65,536, and formatted `show` output to 200,000 including line endings. Lists hold at most 10,000 items. Nesting, expanded data size, and execution work have additional limits.

Tavi programs have no built-in file or network access. The interpreter still runs inside the host process. Its work budget provides no wall-clock deadline or process memory guarantee. For untrusted programs, isolate execution in a resource-limited process, enforce a timeout externally, and cap input before loading it. Traces can contain private inputs. Enable them only where those values can be handled safely.

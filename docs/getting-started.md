# Your first Tavi program

In four quests a player earns 40, 75, 35, and 120 experience points. They start at level 1 and gain a level every 100 XP. What level do they reach after each quest?

Open the [playground](../playground.html) in a browser. It works offline. Replace the editor contents with this program and press **Run** or **⌘ Enter** on Mac, **Ctrl Enter** elsewhere.

```tavi
# Which level do we reach after each quest?
let rewards = [40, 75, 35, 120]
let xpPerLevel = 100

fn level(xp) = 1 + floor(xp / xpPerLevel)

show rewards
  |> scan(0, acc + it)
  |> map(level(it))
```
```text
[1, 2, 2, 3]
```

The player levels up after quests two and four. Try changing `xpPerLevel` to `75`. Quest three now takes the player to level 3, exactly at 150 XP.

The **Engine** menu below the editor controls how Tavi runs your script. **Tree** is the default and evaluates the syntax tree directly. Choose **Bytecode** to compile your script into instructions and run them. Switching engines runs the current editor contents again and preserves your edits.

## Read the program from top to bottom

- `#` starts a comment. Each `let` gives a value a name that stays fixed for the run.
- `fn level(xp)` defines a function. At 115 XP, `floor(115 / 100)` gives one complete level, which we add to the starting level.
- `|>` passes the previous result as the first argument of the next call.
- `scan` starts the running total `acc` at zero and adds each reward `it`. It returns one total per quest.
- `map` applies `level` to each total. Here `it` is the accumulated XP. `show` prints the resulting list.

## Find the first unexpected value

Restore `xpPerLevel` to `100` and run again. Select `scan` in the playground's **Pipeline** panel. You should see `[40, 115, 150, 270]`. If those totals look right but the levels are wrong, check the formula in `level`.

When you want the program itself to use intermediate values, wrap a pipeline in `steps()`. Index zero holds the input. Each following index holds the result of one outer stage.

```tavi
let history = steps(
  [40, 75, 35, 120]
    |> scan(0, acc + it)
    |> map(1 + floor(it / 100))
)
show history[1]
show history[2][1]
```
```text
[40, 115, 150, 270]
2
```

The second line prints the level after quest two. List indexes start at zero, so `[1]` selects the second item. Compare how `scan` records a value per quest and `steps` records a value per stage.

## Try a product metric

An app team wants to count screen loads that took **more than** 300 milliseconds. Put the exact threshold in the test data so you can check what happens at the boundary.

```tavi
let times = [120, 330, 300, 410, 195]
let slow = times |> keep(it > 300)
show slow
show "Slow loads: " + text(len(slow))
```
```text
[330, 410]
Slow loads: 2
```

`keep` selects matching items. `len` counts them and `text` converts the count to a string. Change `>` to `>=` and run again to include the 300 ms load.

## Calculate usage charges

A service includes 100 requests per account each day. Each extra request costs two cents. Apply the allowance to each account before adding the charges.

```tavi
fn charge(requests) =
  if requests <= 100 then 0 else (requests - 100) * 2

let requestsByAccount = [90, 100, 105, 182]
let cents = requestsByAccount |> map(charge(it))
show cents
show cents |> sum
```
```text
[0, 0, 10, 164]
174
```

The second account used its full allowance and owes zero. The third owes ten cents for five extra requests. Keeping the amounts in whole cents makes this rule easy to check. Try an empty list of accounts. The total is still zero.

## Replay a stamina meter

A player starts with 10 stamina and can store up to 20. Each action spends or restores stamina. Apply the limits after every action so the next action starts from the value the player saw.

```tavi
fn limit(x) = if x < 0 then 0 else if x > 20 then 20 else x
let actions = [-12, 8, 15, -20, 7]
show actions |> scan(10, limit(acc + it))
show actions |> fold(10, limit(acc + it))
```
```text
[0, 8, 20, 0, 7]
7
```

The first action empties the meter. The third restores only 12 points because that fills the meter. Use `scan` to replay the sequence and `fold` when you only need the final value. With no actions, `scan` returns `[]` and `fold` returns the starting value, 10.

In an app or game, the host collects the inputs and displays the result. The [embedding guide](embedding.md#send-measurements-to-a-rule) shows how to validate a list of numbers and supply it to a rule.

## Run scripts in a terminal

Use Node.js 18 or later from the repository root. No package installation is needed. The first example is saved in [level-up.tavi](../examples/level-up.tavi).

```sh
node cli.cjs examples/level-up.tavi
node cli.cjs --engine bytecode --trace examples/level-up.tavi
node cli.cjs -e '1..5 |> sum'
echo 'show [20, 15, -12] |> sum' | node cli.cjs -
```

Use `--engine tree` or `--engine bytecode` with a file, an expression, standard input, or the interactive prompt. Omitting the flag selects `tree`.

With either engine, `--trace` prints each completed stage's line number, input preview, name, and output preview to standard error. It includes nested pipelines and reports when the 200-stage trace limit is reached. The script's `show` output stays on standard output.

To see the instructions Tavi generates, use `--disassemble`. This compiles the source and prints the bytecode listing without executing the program. It accepts a file, `-e`, or standard input.

```sh
node cli.cjs --disassemble examples/level-up.tavi
node cli.cjs --disassemble -e 'show 1..5 |> sum'
```

Run `node cli.cjs` in a terminal for an interactive prompt. Enter one complete statement per line. The prompt and `-e` print the final bare expression automatically. Use `.clear` to start fresh or `.exit` to quit.

When a script fails, read the reported line and column first. For example, setting `xpPerLevel` to zero points to the division in `level`. Check the divisor and set it to a positive number. Run again to see the pipeline.

## Where to go next

- [Build a native executable](native.md) to run the quest example without Node.js.
- [Call Tavi from a JavaScript app](embedding.md) to inspect results and traces in your own code.
- [Explore the example programs](../examples/) to try other rules.

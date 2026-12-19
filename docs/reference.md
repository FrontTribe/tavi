# Tavi 0.8.0 language reference

Tavi evaluates expressions over numbers, booleans, strings, lists, records and `null`. A pipeline passes each result to the next function. Wrap the pipeline in `steps()` to use intermediate results in the program.

```tavi
let readings = [8, -1, 4, 6]
let history = steps(readings |> keep(it >= 0) |> sum)
show history[1]
show history[2]
```
```text
[8, 4, 6]
18
```

Each example is a complete script. See the [grammar](grammar.ebnf) for syntax and the [built-in functions](builtins.md) for individual calls.

## Execution engines

All targets share the parser. The default `tree` engine evaluates the syntax tree directly. The `bytecode` engine compiles that tree to instructions for a virtual machine implemented in JavaScript. Engine selection belongs to the host or CLI. A script needs no changes to switch engines.

Use `node cli.cjs --engine bytecode file.tavi` to run the virtual machine or `node cli.cjs --disassemble file.tavi` to inspect the instructions without running them. See the [bytecode guide](bytecode.md) and [embedding guide](embedding.md) for more detail.

The experimental [native compiler](native.md) builds a standalone executable with `node cli.cjs build file.tavi -o ./app`. It translates the parsed program into Rust and runs `rustc` at build time. See [native compatibility](native.md#compatibility-and-safety) for numeric and Unicode differences.

## Source and statements

Tavi parses the entire source, then executes statements in order. Each run starts with fresh bindings. Indentation is optional. Outside a string, `#` starts a comment that lasts through the end of the line.

| Form | Effect |
| --- | --- |
| `let name = expression` | Evaluate the expression once and bind the result to a new global name. |
| `fn name(parameters) = expression` | Define a named function. Its body runs when called. |
| `record Name(field: Type)` | Declare a record type and constructor with one or more typed fields, or use `record Name()` for an empty record. |
| `show expression` | Evaluate and print the value. |
| `expression` | Evaluate the value. A script leaves it unprinted. |

A newline or `;` separates statements. Parentheses, brackets and braces allow line breaks anywhere between tokens. Outside those delimiters, continue a line where an expression is required, such as after `=` or a binary operator. A line break can also appear on either side of `|>` or before `then` and `else`. Lists, records, calls and parameter lists allow a trailing comma.

```tavi
fn price(count, rate) =
  if count >= 10
  then count * rate - 5
  else count * rate

let order = [
  price(12, 3),
  price(2, 4),
]
show order
  |> sum
```
```text
39
```

Scripts print only `show` results. The prompt and `-e` also echo a final bare expression. A string prints without quotes. Inside a list, strings use double quotes and JSON escaping. Booleans print as `true` and `false`. The built-in `text(value)` returns the display form as a string.

## Names and scope

Names are case-sensitive and match `[A-Za-z_][A-Za-z0-9_]*`. The reserved words are `let`, `fn`, `show`, `if`, `then`, `else`, `true`, `false`, `null`, `and`, `or` and `not`. The name `record` introduces a declaration only at the start of a statement when followed by a name. Existing functions named `record` still work.

When migrating from 0.6 or earlier, rename variables or functions called `null` and any global definitions named `keys`, `has` or `put`. These names now denote a literal or a built-in function.

- Global values and functions share one set of names. A definition cannot replace an earlier definition, the numeric constant `pi` or a built-in function.
- A function takes exactly its declared number of arguments. Parameter names must be distinct. Its single body expression supplies the return value.
- A function looks up values in its parameters first, then in globals defined by the time the call runs. Caller-local names stay in the caller. A parameter can hide a global of the same name.
- Calls resolve a function by name. Functions can call themselves or other functions already defined when the call executes. Functions cannot be stored in a list or passed as values.
- Bindings, lists and records are immutable. Pass a new value to the next expression to represent a change.

```tavi
fn cost(quantity) = quantity * rate
fn factorial(n) = if n <= 1 then 1 else n * factorial(n - 1)
let rate = 4
show cost(3)
show factorial(5)
```
```text
12
120
```

## Values and type rules

| Type | Rules |
| --- | --- |
| Number | Finite IEEE 754 double. Decimal literals include `42`, `.5`, `2.75` and `1e-3`. A leading minus is a unary operator. Rounding follows floating-point arithmetic. |
| Boolean | Only `true` and `false` satisfy a boolean check. |
| String | Single or double quotes delimit one line of Unicode text. Supported escapes are `\n`, `\r`, `\t`, `\\`, `\"` and `\'`. |
| List | An ordered, eagerly evaluated sequence. Elements can mix types and include other lists. `[]` is empty. |
| Record | An immutable mapping from distinct text keys to values. `{}` is empty. |
| Null | The single value `null` represents an explicit absence. It cannot be used as a condition. Test it with `== null`. |

Lists and strings use zero-based indexing. An index must be a nonnegative safe integer smaller than the length. String indexing and `len` count Unicode code points. A visible character composed of multiple code points can occupy several positions.

A safe integer is a whole number from −9,007,199,254,740,991 through 9,007,199,254,740,991. A range `a..b` requires two safe integers and builds a list in steps of one, including both endpoints. Equal endpoints give a one-item list.

```tavi
let sky = "A🌕é"
show [len(sky), sky[1]]
show [[1, 2], [3, 4]][1][0]
show 3..1
show 4..4
```
```text
[3, "🌕"]
3
[3, 2, 1]
[4]
```

## Records and dictionaries

A record literal lists fields inside braces. Field values evaluate from left to right. Keys can be identifiers or quoted strings. Quote reserved words, empty strings and keys containing spaces or punctuation. Duplicate keys are syntax errors. Reading a field with `p.hp` is equivalent to `p["hp"]`. Brackets also accept a computed text key.

```tavi
let first = {hp: 10, "display name": "Kai", target: null}
let next = first |> put("hp", first.hp - 3)
show [first.hp, next.hp, next["display name"]]
show has(next, "target")
show if has(next, "rank") then next.rank else 0
show next
```
```text
[10, 7, "Kai"]
true
0
{"display name": "Kai", "hp": 7, "target": null}
```

An absent key raises a missing-field error. A present key may hold `null`. The [record functions](builtins.md#work-with-records-and-dictionaries) distinguish these cases and support updates without mutation. Records compare recursively by keys and values, independent of insertion order. Both `keys` and the printed form use ascending UTF-16 code unit order. Records print with quoted, escaped keys and nested strings.

## Checked records and collections

Declare a record before referring to it as a type. Each field needs a type. The declaration defines a constructor that takes arguments in field order. An annotation on a `let` binding checks the resulting value. Annotated function parameters are checked in declaration order after evaluating the arguments and before running the body, even when a parameter is unused.

```tavi
record Player(name: Text, hp: Number)
fn alive(player: Player) = player.hp > 0
let team: [Player] = [
  Player("Kai", 12),
  {hp: 0, name: "Sol"},
  Player("Mia", 5),
]
show team |> keep(alive(it)) |> map(it.name)
show team |> map(it.hp) |> sum
```
```text
["Kai", "Mia"]
17
```

The built-in type names are `Number`, `Text`, `Bool`, `Null`, `Record` and `List`. Both `Record` and `List` allow mixed contents. Brackets require each item to satisfy the enclosed type. For example, `[[Number]]` is a list of numeric lists. An empty list passes any list annotation. Unknown type names and repeated record declarations are syntax errors. Recursive record declarations and forward references to types are unsupported.

Checks run when the binding or call executes. They never convert values. A named record accepts any record with exactly the declared keys and matching types, including a literal with fields in another order. Extra or missing fields fail the check. The constructor returns an ordinary record. Calling `put` can change its shape, so use another annotation where the result must keep the original fields. For example, `let counts: [Number] = [1, "2"]` raises `Expected [Number] for "counts".`

## Operators and evaluation order

Rows run from strongest to weakest binding. Binary operators at the same level associate left to right. Prefix operators nest from right to left. Use parentheses to override grouping.

| Operators | Meaning |
| --- | --- |
| `f(...)`, `x[i]` and `x.name` | Named call, indexing and field access |
| Unary `-`, `not` | Numeric negation and boolean negation |
| `*`, `/`, `%` | Multiplication, division and remainder. A nonzero remainder has the dividend's sign. |
| `+`, `-` | Addition and subtraction. `+` also concatenates two strings or two lists. |
| `..` | Inclusive integer range |
| `==`, `!=`, `<`, `<=`, `>`, `>=` | Equality works on all values. Ordering requires numbers. |
| `and` | Skip the right operand if the left is false. |
| `or` | Skip the right operand if the left is true. |
| `\|>` | Pass the left result as the first argument of a named call. |

Arithmetic requires numbers except for the two concatenation forms. Division or remainder by zero and nonfinite numeric results raise errors. There is no implicit text or boolean conversion. Different types compare unequal. Lists compare recursively by length, element order and value. To test a numeric interval, write `lo <= x and x <= hi`.

Ordinary operands and call arguments evaluate from left to right. `and` and `or` require booleans for each operand they evaluate. An `if condition then yes else no` expression evaluates the boolean condition and just the selected branch. Both branches are required and can yield different types. The `else` expression extends as far as it can. Parenthesize the whole conditional to pipe its selected value.

```tavi
show 10 - 2 * 3
show [1, [2]] == [1, [2]]
show "3" == 3
show false and (1 / 0 == 0)
show (if true then [3, 4] else []) |> sum
```
```text
4
true
false
false
7
```

## Pipelines and per-item expressions

`input |> f(a, b)` calls `f(input, a, b)`. A stage with no extra arguments can use `|> f` or `|> f()`. A pipe can pass any value accepted by the next function. User-defined functions follow the same rule.

Pipeline results and errors behave as if each stage finishes before the next one starts. The [native compiler](native.md#how-native-pipelines-run) can combine stages when that preserves the observable behavior. Calling `steps` still gives you the input and every outer stage result.

```tavi
fn discount(price, amount) = price - amount
show 25 |> discount(4)
show 1..5 |> take(3) |> sum
```
```text
21
6
```

Four built-ins evaluate a body expression once per input item, in order. Each iteration binds `it` to the item and `index` to its zero-based position in that stage's input. Inner transforms introduce their own item and index. When the inner transform finishes, the outer bindings are still available.

| Stage | Result |
| --- | --- |
| `map(body)` | A list of body results. |
| `keep(test)` | The original items whose test returns `true`. Each test must return a boolean. |
| `fold(seed, body)` | The final accumulator, or the seed for an empty input. |
| `scan(seed, body)` | All updated accumulators in order, excluding the initial seed. Empty input gives `[]`. |

For `fold` and `scan`, the seed evaluates once in the surrounding scope. Each iteration binds `acc` to the previous accumulator and replaces it with the body result. The names `it`, `index` and `acc` are ordinary identifiers outside the contexts that bind them. To use one inside a named function, pass it as an argument.

```tavi
let changes = [4, -7, 2]
show changes |> scan(10, acc + it)
show changes |> fold(10, acc + it)
show changes |> keep(it > 0) |> map([index, it])
```
```text
[14, 7, 9]
9
[[0, 4], [1, 2]]
```

## Stage history and tracing

`steps(pipeline)` returns a list containing the initial input followed by the result of each outer stage. Its argument must be a pipeline expression with at least one `|>`. A variable holding a completed result has no history. Piping into `steps` is an error.

```tavi
let rows = [[1, 2], [3, 4]]
let history = steps(rows |> map(it |> sum) |> sum)
show history
show history[1] |> max
```
```text
[[[1, 2], [3, 4]], [3, 7], 10]
7
```

In this example, `steps` captures the rows, their sums and the total. The two inner calls to `sum` contribute to the result of `map`. Each stage runs once.

| Tool | What it records |
| --- | --- |
| `steps` | One value before the outer pipeline and one after each outer stage, available to the program. |
| `scan` | One updated accumulator per input item, available to the program. |
| `--trace` | Stage inputs and outputs in completion order, including nested pipelines. The CLI writes previews to standard error. |

With tracing enabled on the tree or bytecode engine, the example records `sum`, `sum`, `map`, `sum` and finally the separate `max` stage. Ordinary calls without a pipe do not create trace entries. Tracing leaves the program's values and printed output unchanged.

## Errors and limits

A syntax or runtime error stops the run. Diagnostics include a message, line and column, starting at 1. Columns count UTF-16 code units. For example, `show missing` reports an unknown name at line 1, column 6. The CLI buffers script output until the run succeeds.

| Resource | Limit per run |
| --- | ---: |
| Source length before line-ending normalization | 100,000 UTF-16 code units |
| String length | 65,536 UTF-16 code units |
| Items per list or range, or fields per record | 10,000 |
| Combined list and record nesting | 64 |
| Bracket pairs in a type annotation | 64 |
| Expanded size per list or record | 100,000 units |
| Parser expression nesting | 256 |
| Simultaneously active expression evaluations | 256 |
| Execution budget | 2,000,000 work units |
| Printed output, counting a newline for each `show` | 200,000 UTF-16 code units |
| Trace entries | 200 |

Each number, boolean, `null`, list container and record container counts as one expanded unit. A string counts as one plus its UTF-16 length. A container includes every element recursively, counting shared values each time they appear. A record also includes the size of each key as a string. These rules apply to histories returned by `steps` as well. Each runtime annotation check spends the expanded size of the checked value.

Evaluation spends at least one work unit per expression, with additional charges for operations such as building lists, processing strings and comparing values. Deep recursion can reach the evaluation limit well before 256 function calls. Exceeding a size, nesting or work limit raises an error. When the trace fills, execution continues and the interpreter marks the trace as truncated if another stage completes.

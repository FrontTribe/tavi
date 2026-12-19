# Tavi 0.8.0 built-in functions

Use the exact number of arguments shown. A pipe supplies the first argument, so `take(scores, 3)` and `scores |> take(3)` are equivalent. The special form `steps` must wrap a pipeline. Inputs stay unchanged.

## Work with records and dictionaries

Use a [record](reference.md#records-and-dictionaries) as a dictionary with text keys. To read a known field use `player.hp`. To compute a key use `player[key]`. Reading a missing field raises an error. Check for it with `has` first.

| Call | Returns |
| --- | --- |
| `keys(record)` | A list of the record's keys sorted by UTF-16 code unit. |
| `has(record, key)` | Whether the text key exists, even when its value is `null`. |
| `put(record, key, value)` | A new record with the field added or replaced. |
| `len(record)` | The number of fields. An empty record has length zero. |

This example counts collected items. The first occurrence of a name sets its count to one.

```tavi
fn collect(counts, item) =
  put(counts, item, if has(counts, item) then counts[item] + 1 else 1)
let bag = ["pear", "lime", "pear"] |> fold({}, collect(acc, it))
show keys(bag)
show bag.pear
```
```text
["lime", "pear"]
2
```

## Transform a list

Each body expression runs once per item, in order. Within the body, `it` is the current item and `index` is its zero-based position in the input list `xs`. For `fold` and `scan`, `acc` starts at the seed and takes the value of each body result. The seed can be any value and is evaluated once, even for an empty list.

| Call | Returns |
| --- | --- |
| `map(xs, expr)` | A list containing one result per item. Empty input gives `[]`. |
| `keep(xs, test)` | A list of the original items for which the test returns `true`. The test must produce a boolean. Empty input gives `[]`. |
| `fold(xs, seed, expr)` | The final accumulator, or the seed if the input is empty. |
| `scan(xs, seed, expr)` | A list of updated accumulators, excluding the initial seed. Empty input gives `[]`. |

### Game example · Health after each turn

Clamp health between 0 and 100 after every hit or recovery. A hit that reaches zero can still be followed by a recovery.

```tavi
fn health(hp, delta) = max([0, min([100, hp + delta])])
let turns = [-25, 50, -120, 10]
show turns |> scan(80, health(acc, it))
show turns |> fold(80, health(acc, it))
```
```text
[55, 100, 0, 10]
10
```

## Inspect a pipeline

`steps(pipeline)` returns a list containing the initial input followed by the result of each outer stage. Each stage runs once. A pipeline inside a stage contributes only to that stage's result. Pass the pipeline expression directly. Both `steps(42)` and `42 |> steps` raise errors.

```tavi
let scores = [8, 15, 3, 10]
let history = steps(scores |> sort |> reverse |> take(2))
show history[1]
show history[3]
```
```text
[3, 8, 10, 15]
[15, 10]
```

Use [tracing](reference.md#stage-history-and-tracing) to inspect nested stages without collecting their results in a program.

## Count, select and summarize

Here `xs` is a list of any values and `numbers` is a list containing only numbers. A count `n` must be a nonnegative safe integer.

| Call | Returns |
| --- | --- |
| `len(x)` | The number of list items, record fields or Unicode code points in a string. Empty inputs give `0`. |
| `take(xs, n)` | A list of the first `n` items, or all items if `n` exceeds the length. |
| `drop(xs, n)` | The remaining list after skipping `n` items. Skipping the full length or more gives `[]`. |
| `reverse(xs)` | A list with the items in reverse order. |
| `sort(numbers)` | A list sorted in ascending numeric order, keeping duplicates. |
| `sum(numbers)` | The numeric total. An empty list gives `0`. |
| `min(numbers)` | The smallest number. An empty list raises an error. |
| `max(numbers)` | The largest number. An empty list raises an error. |

## Format text

| Call | Returns |
| --- | --- |
| `text(value)` | A string in the same format as `show`. Strings inside lists and records appear quoted and escaped. |
| `upper(s)` | The uppercase form of string `s`, using Unicode case conversion. |
| `lower(s)` | The lowercase form of string `s`, using Unicode case conversion. |
| `join(xs, separator)` | A string made by formatting each item as with `text` and inserting the separator string between items. An empty list gives `""`. |

### App example · A compact recipient list

Skip empty names, number the remaining recipients and combine them into one line.

```tavi
let names = ["kai", "", "mia", "noa"]
let labels = names
  |> keep(len(it) > 0)
  |> map(text(index + 1) + ". " + upper(it))
show labels |> join(" / ")
```
```text
1. KAI / 2. MIA / 3. NOA
```

## Math

Each function takes one finite number and returns a finite number. Trigonometric functions use radians. The built-in constant `pi` is approximately 3.141592653589793.

| Call | Returns |
| --- | --- |
| `abs(x)` | Absolute value. |
| `round(x)` | Nearest integer. Halfway cases round toward positive infinity, so `round(-1.5)` gives `-1`. |
| `floor(x)` | Greatest integer less than or equal to `x`. |
| `ceil(x)` | Smallest integer greater than or equal to `x`. |
| `sqrt(x)` | Nonnegative square root. Negative input raises an error. |
| `sin(x)` | Sine of the angle. |
| `cos(x)` | Cosine of the angle. |

```tavi
let angle = pi / 2
let radius = 30
show [round(radius * cos(angle)), round(radius * sin(angle))]
show sqrt(3 * 3 + 4 * 4)
```
```text
[0, 30]
5
```

Invalid argument types, nonfinite results and values exceeding the [execution limits](reference.md#errors-and-limits) raise a language error.

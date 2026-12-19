# Share rules between files

A Tavi project can share record definitions, constants and functions. Use one `import` per line at the beginning of the entry file. Imports work with file execution, bytecode, disassembly and native builds. The browser playground and a standalone source string have no filesystem.

## Run an inventory calculation

The [inventory project](../projects/inventory/) has two files. The [library](../projects/inventory/items.tavi) defines an item and two functions. The [entry file](../projects/inventory/main.tavi) starts with `import "./items.tavi"`. It creates two kinds of stock and calculates the value of all three items.

```sh
node cli.cjs projects/inventory/main.tavi
node cli.cjs --engine bytecode projects/inventory/main.tavi
node cli.cjs build projects/inventory/main.tavi -o ./inventory
```

Both runs print `190`. These are the equivalent declarations in one file.

```tavi
record Item(name: Text, count: Number, cost: Number)
fn subtotal(item: Item) = item.count * item.cost
fn inventoryValue(stock: [Item]) = stock |> map(subtotal(it)) |> sum
let stock: [Item] = [Item("Lamp", 2, 35), Item("Desk", 1, 120)]
show inventoryValue(stock)
```
```text
190
```

## Resolution and scope

- To load a [local package](packages.md), use a bare package name such as `import "score"`. The loader verifies the vendored copy against the project lock. Access to the package cache through a relative import is rejected.
- Start relative imports with `./` or `../`. Use forward slashes and include the `.tavi` extension. Paths are relative to the importing file. Use single or double quotes without escapes.
- The closest ancestor containing `tavi.json` is the project root. With no manifest the entry file’s directory is the root. Paths, including resolved symbolic links, must stay inside the project.
- A library can contain `record`, `fn` and `let` declarations. It cannot print or run a bare expression. Declarations from dependencies run first, in import order, once per canonical file. All files share the same global scope. Duplicate definitions raise an error.
- Import cycles fail. A program can load at most 128 files, with 32 files on the active import chain. The combined source limit is 100,000 UTF-16 code units, including inserted line breaks.

## Embed a project

Use the file loader before compiling. It returns combined source and a table that maps each combined line back to its original file and line. Pass runtime errors through `locate(error, locations)` for source diagnostics.

```js
const { load } = require('./modules.cjs');
const { compile } = require('./tavi.cjs');
const { source } = load('projects/inventory/main.tavi');
console.log(compile(source)().value); // 190
```

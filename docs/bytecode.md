# Bytecode and the virtual machine

The playground and Node.js runtime offer two engines. The default **tree** engine walks the parsed expressions. The **bytecode** engine translates those expressions into a sequence of instructions, then runs the instructions on a virtual machine (VM) written in JavaScript.

Both engines accept the same files. No changes to Tavi syntax are needed.

## Run a program

In the [playground](../playground.html), choose **Bytecode** from the **Engine** menu below the editor. Selecting another engine reruns the current script. The pipeline inspector works with either engine.

```tavi
show 1..3 |> map(it * 2) |> sum
```
```text
12
```

From the repository root, run the same example and then inspect the instructions.

```sh
node cli.cjs --engine bytecode -e 'show 1..3 |> map(it * 2) |> sum'
node cli.cjs --disassemble -e 'show 1..3 |> map(it * 2) |> sum'
```

Use `--trace` to see the values produced by pipeline stages during a run. Use `--disassemble` to inspect the compiler's output without executing anything. For example, `show 1 / 0` can be disassembled. It raises a division error only when executed.

## Read the listing

The first example builds a list, doubles each item, then adds the results. Here are the instructions for the loop, with spacing condensed.

```text
5  1:11  ITERATE  10  +0  map
6  1:18  LOCAL     0  +2  it
7  1:23  CONST     2  +1  2
8  1:21  MUL       0  +0  *
9  1:11  NEXT      6  +0  map
```

- The first column is the instruction address. The second gives the original line and column.
- `ITERATE` initializes the loop. Empty input jumps to address 10.
- `LOCAL` reads the current item from slot 0. `CONST` loads a value from the constant table. `MUL` replaces its two operands with their product.
- `NEXT` collects the value and jumps to address 6 if another item remains.
- The `+` column shows how many expression entries the VM charges at that instruction. Some instructions charge several together. Operations such as creating a list have additional costs.

Addresses and instruction names are implementation details and can change between versions.

## Compile once and reuse

For repeated runs of the same script, keep the callable returned by `compile`. Its instructions are reused. Every call starts with new bindings, output, traces and a fresh execution budget.

```js
const { compile } = require('./tavi.cjs');
const execute = compile('show 1..3 |> map(it * 2) |> sum');
console.log(execute().value); // 12
console.log(execute({ trace: true }).trace[0].output.join(',')); // 2,4,6
console.log(execute.disassemble().includes('MUL')); // true
```

`prepare(source, { engine: 'bytecode' })` is equivalent to `compile(source)`. For one run, use `run(source, { engine: 'bytecode' })`. The latter includes compilation each time. The compiler has an upfront cost, so measure both modes on your own workload. See the [embedding guide](embedding.md) for passing validated data and handling errors.

## How the VM preserves behavior

Each instruction is a 32-bit word containing an 8-bit opcode and a 24-bit operand. Tables hold constants, function entries and source locations. Function parameters and the loop bindings `it`, `index` and `acc` use numbered slots. Calls save the return address and frame information on an explicit stack.

Branches skip the unselected part of `if`, `and` and `or`. Ordinary pipeline stages run in order. `steps` captures the outer pipeline, while tracing records nested stages as they finish. The VM keeps source positions for runtime diagnostics and checks the same [language limits](reference.md#errors-and-limits) as the tree engine.

The compiled callable lives in the current JavaScript process. There is no persistent bytecode cache or bytecode file loader. To build a standalone executable from the same Tavi source, use the [native compiler](native.md).

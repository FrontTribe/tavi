# Developer tools

Use the Tavi CLI to check a script before running it, inspect a replay, and compare the results of both JavaScript engines. Run these commands from the repository root with Node.js 18 or later.

## Check code without running it

```sh
node cli.cjs check examples/squares.tavi examples/history.tavi
node cli.cjs check --json examples/squares.tavi
```

The checker reads declarations, function arguments, pipeline bindings, imports and both sides of conditionals. It reports syntax errors, unknown names, duplicate definitions, calls with the wrong number of arguments and direct reads before a declaration. It does not evaluate expressions. A check can succeed even when a particular input causes division by zero, an out-of-bounds index, a type mismatch or a call to a function whose globals are not ready.

Use `check --input` for programs that receive an external `input` binding. Use `-` to check a self-contained script on standard input. Pass a file path for imports.

A successful JSON check returns `{"ok":true,"diagnostics":[]}`. For example, checking `show prce` after `let price = 3` produces a diagnostic like this.

```json
{
  "ok": false,
  "diagnostics": [
    {
      "file": "cart.tavi",
      "line": 2,
      "column": 6,
      "severity": "error",
      "code": "T002",
      "message": "Unknown name \"prce\".",
      "hint": "Did you mean \"price\"?"
    }
  ]
}
```

Paths can be absolute. Locations are one-based. The first syntax error stops parsing a file. After a successful parse, the checker returns up to 100 diagnostics per file. Use the code and location to identify a problem. The optional hint suggests a repair that you can check again.

| Code | Meaning |
| --- | --- |
| `T001` | Syntax error |
| `T002` | Unknown name or function |
| `T003` | Argument count mismatch |
| `T004` | Duplicate definition |
| `T005` | Invalid use of `steps` |
| `T006` | Unknown type in a checked binding |
| `T007` | Direct use before definition |
| `T100` | Language error during loading or execution |
| `T200` | File or tooling error |

## Format a file

```sh
node cli.cjs fmt examples/squares.tavi
node cli.cjs fmt --check examples/squares.tavi
node cli.cjs fmt --write examples/squares.tavi
```

The first command prints a preview. The second exits with status 1 when the file needs formatting. The last replaces the named file if it changed. Preview the changes or commit your work before using `--write`. The formatter refuses to replace symbolic links or files with multiple hard links. It reparses the result and compares syntax trees before writing.

The formatter adjusts spaces around operators, indentation, blank lines and the final newline. It preserves comments, string contents and existing line breaks between expressions. It can change the spacing in trace labels and the line and column numbers in diagnostics. Use `fmt -` to format standard input.

## Step through a recorded run

```sh
node cli.cjs debug examples/squares.tavi
node cli.cjs debug --all examples/squares.tavi
node cli.cjs debug --json examples/squares.tavi
```

The debugger executes once with the tree engine and captures completed statements and pipeline stages. In a terminal it opens the first snapshot. Standard output receives the complete replay in noninteractive mode. Use `--interactive` for a scripted sequence of debugger commands or `--all` for a plain listing.

| Command | Effect |
| --- | --- |
| Enter or `next` | Advance one snapshot. |
| `back` | Review the previous snapshot. |
| `locals` | List completed top-level bindings at this point. |
| `print total` | Inspect the value of the binding named `total`. |
| `break 7` | Toggle a stop on line 7 in any loaded source file. |
| `continue` | Jump to the next matching stop or the last snapshot. |
| `quit` | Close the replay. |

Try `break 7`, then `continue` and `print total` on the squares example. The total is 220. The replay shows up to 500 events, including at most 200 pipeline stages. Long values are abbreviated. A failed statement reports its error and leaves earlier snapshots available. This debugger inspects completed statements and their pipelines. It cannot change values, pause inside a function or resume a failed program.

## Test a rule

Save this program as `rewards.test.tavi`. The last expression is the assertion. It must return the boolean `true`.

```tavi
fn reward(stage) = if stage > 3 then 10 else stage * 2
let earned = 1..4 |> map(reward(it))
show earned
earned == [2, 4, 6, 10] and sum(earned) == 22
```
```text
[2, 4, 6, 10]
```

```sh
node cli.cjs test rewards.test.tavi
node cli.cjs test --json .
```

Each test runs in a fresh environment. The runner compares tree and bytecode results and requires a final expression equal to `true`. A final `show true` alone fails. An error, a false assertion, different results or an empty suite produces a nonzero exit status.

Pass one or more files or directories. With no arguments the runner starts in the current directory. It recursively collects `*.test.tavi` files and skips hidden entries, symbolic links, `dist`, `target`, `node_modules` and `tavi_modules`. Use a file path to test another filename. The [native guide](native.md#check-an-optimized-calculation) explains how to verify the compiled executable separately.

## Profile repeated execution

```sh
node cli.cjs profile --engine tree --runs 100 examples/squares.tavi
node cli.cjs profile --engine bytecode --runs 100 --json examples/squares.tavi
```

Each command measures preparation, first execution, then the median and 95th percentile of warmed executions in milliseconds. Tavi prepares once, runs five additional warm-ups and collects 50 samples by default. Choose 1 to 1,000 samples with `--runs`. The profile excludes module loading, file access, console printing and the comparison of each result with the first. It includes the cost of formatting `show` output inside the program. The timer and JavaScript runtime can dominate small examples.

The commands `test`, `debug` and `profile` accept `--input FILE` to bind a JSON fixture. Tavi reads the file once and passes its data into each execution. Use a file path for the fixture. The debugger reserves standard input for navigation. The checker accepts `--input` alone because it only needs to know that the name is available. Commands return status 0 on success, 1 for a diagnostic or failed check and 2 for invalid usage.

## Install the VS Code extension

The [extension source](../editors/vscode/) includes syntax highlighting, snippets, built-in function completions, diagnostics for unsaved text and a document formatter. It ships with the repository. No marketplace account or package installation is required.

Close VS Code and run the staging command in a fresh destination under your VS Code extensions directory. For a standard installation on macOS or Linux, use the following command.

```sh
node editors/vscode/stage.cjs "$HOME/.vscode/extensions/fronttribe.tavi-1.0.0"
```

For Windows PowerShell, use the following command.

```powershell
node editors/vscode/stage.cjs "$env:USERPROFILE\.vscode\extensions\fronttribe.tavi-1.0.0"
```

Open a `.tavi` file and choose **Format Document** to try formatting. Type `fn`, `record`, `scan` or `map` for snippets. The extension checks the current buffer with its bundled parser. It allows the host binding `input` and does not run scripts or load imports. For files with imports, run the CLI checker to resolve names across files. The staging command refuses to overwrite an existing folder.

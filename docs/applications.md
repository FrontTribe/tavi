# Build an application

Use Tavi for a calculation and let the host supply data, files or requests. A rule can run on a new JSON value each time. This guide includes a command-line report, a local HTTP scoreboard and a small tool-calling loop.

## Read a data file

Run the [score summary](../projects/service/summary.tavi) with the [sample scores](../projects/service/scores.json). The script checks the incoming list against a record type and returns its length and sum.

```sh
node cli.cjs --input projects/service/scores.json --json projects/service/summary.tavi
```

The result is `{"count":2,"total":40}`. Use `--engine bytecode` to run the same program in the VM. Use `--output report.json` for a new file. The CLI refuses to replace an existing file.

- `--input FILE` reads one UTF-8 JSON document up to 1 MiB. Use `--input -` for standard input. Supply the program separately when reading data from standard input.
- `--json` writes the final value as one JSON document. The result of an empty program or final function declaration is `null`. A `show` statement still evaluates, but its displayed text is omitted in this mode.
- Invalid data and program errors set exit status 1. In JSON mode, read the error object on standard error. Invalid CLI arguments set exit status 2. Tracing also uses standard error, so leave it off for structured error consumers.
- The host validates finite numbers, Unicode and nesting. If a key occurs twice, the last value wins. Use strings for large identifiers and precise decimal text. Normal Tavi [resource limits](reference.md#errors-and-limits) still apply.

To build a [standalone data processor](native.md#read-and-write-json-from-a-native-command), use a fresh path. Run these commands in a Unix shell.

```sh
node cli.cjs build projects/service/summary.tavi --input-json --json -o ./summary
./summary < projects/service/scores.json
```

## Run the scoreboard

Start the [local scoreboard](../projects/service/scores.tavi). In a second terminal, submit a score and read the updated list.

```sh
node cli.cjs serve projects/service/scores.tavi --port 3030
```

```sh
curl -H 'Content-Type: application/json' -d '{"player":"Kai","points":25}' http://127.0.0.1:3030/scores
curl http://127.0.0.1:3030/scores
```

The first call returns status 201. The second returns `{"scores":[{"player":"Kai","points":25}],"total":25}`. The example retains the newest 100 scores. Press Ctrl+C to stop the server.

The server compiles a trusted handler once. Each call receives `input.method`, `input.path`, `input.query`, `input.body` and `input.state`. A GET request has a null body. POST expects `application/json`. Repeated query keys use the last value. The handler returns a record containing a numeric `status` and a JSON-compatible `body`. A successful POST may also return the next `state`. Requests run one at a time after the body arrives. Invalid JSON returns 400, an unsupported content type 415 and a Tavi evaluation error 422.

State starts at `null`. By default it lasts for the life of the process. Add `--store scores-state.json` to persist it between restarts. Use a dedicated path and one writer. The server verifies the saved format and rejects unrelated data or unexpected external edits. The snapshot is limited to 1 MiB. Larger applications should manage transactions in a database through their host.

**Keep this development server local.** It listens on IPv4 loopback, accepts local Host headers and rejects requests carrying an Origin header. It has no authentication or TLS. Any local process can submit scores. Avoid sensitive data and run only trusted handlers. The language budget does not isolate a process.

## Give a rule access to tools

Run the [agent example](../projects/agent/runner.cjs).

```sh
node projects/agent/runner.cjs
```

A [Tavi policy](../projects/agent/decide.tavi) first requests an inventory lookup. JavaScript runs the registered function and passes the result back to the rule. The rule chooses to ship a lamp and returns `{"action":"ship","sku":"lamp"}`. The example never places an order.

The host accepts an asynchronous decision function and a map of approved tools. It rejects unregistered names and stops after eight steps by default. Each tool validates its own arguments. This demonstration uses a deterministic policy and a local inventory. It needs no model credentials. For model integration, validate model output before dispatch, restrict the tools and require authorization for any external action.

# Tavi design goals

[Tavi 0.2.0](reference.md) ships a tree interpreter and a [bytecode compiler and virtual machine](bytecode.md). Both engines run in JavaScript. The release preserves 0.1 syntax and adds instruction inspection. Native code generation, WebAssembly and direct host bindings are proposals. The sections below describe how to evaluate future changes.

## 1. Make programs easy to read and repair

Keep a small set of explicit forms. Document which names a transform binds, how values flow into a stage and what happens on empty input. Each new feature should include a complete example, its printed output, a boundary test and an error example.

Test whether people and coding agents can predict output, author a function and repair a faulty script using only the [compact guide](agents.md). Record first attempts and failures by task. Vary the model and use previously unseen programs. A high score on familiar examples says little about a new project.

## 2. Speed up repeated work

Applications can already reuse an expression tree with `prepare(source)` or a compiled program with `compile(source)`. Both construct intermediate lists eagerly. The next step is to measure where each engine spends time.

1. Measure parsing separately from repeated execution. Profile function calls, numeric loops, allocations and example game updates.
2. Profile instruction dispatch and local variable access. Compare any proposed changes with both current engines on the same inputs.
3. Try combining compatible numeric pipeline stages. Preserve observable intermediate values for `steps` and tracing, evaluation order, errors and resource limits. Keep separate stages whenever a transformation would change those semantics.
4. Prototype a native or WebAssembly backend and run the same behavior tests against it. Include compilation time, deployment size and host integration costs.

Use equivalent optimized Rust programs as a performance target. Compare the same input and observable result, disclose which work is timed, and include both typical and slow batches. Report memory use and startup separately when measured. Avoid a single speed claim across different workloads.

## 3. Prove the same core works in different products

| Scenario | Working rule today | Proposed next test |
| --- | --- | --- |
| App analytics | Count screen loads above a threshold | Pass structured records through a typed host API and check invalid input. |
| Game simulation | Accumulate XP or clamp health after a hit | Run a fixed sequence of updates with a host clock, then verify deterministic replay and measure the update budget. |
| Data tools | Filter and transform bounded lists | Compare a streaming operation with its eager equivalent, including early errors. |

A narrow host API for validated inputs would let applications reuse prepared code with changing data. File access, networking and rendering need explicit capabilities and error handling. Keep those decisions visible to the embedding application.

## Compatibility

Use the tree interpreter and executable examples as the reference for other engines. Check returned values, printed output, error positions, trace order and limits across implementations. Record changes to syntax, arithmetic, scope or diagnostics in the same change as the implementation. A passing performance test cannot establish semantic equivalence.

# Tavi design goals

[Tavi 0.9.0](reference.md) ships a tree interpreter, a [bytecode virtual machine](bytecode.md) and an experimental [native compiler](native.md). Native builds use Rust to produce a standalone executable. Both JavaScript engines accept [runtime data](embedding.md#send-measurements-to-a-rule). WebAssembly remains a proposal. The sections below describe how to evaluate future changes.

## 1. Make programs easy to read and repair

Keep a small set of explicit forms. Document which names a transform binds, how values flow into a stage and what happens on empty input. Each new feature should include a complete example, its printed output, a boundary test and an error example.

Test whether people and coding agents can predict output, author a function and repair a faulty script using only the [compact guide](agents.md). Record first attempts and failures by task. Vary the model and use previously unseen programs. A high score on familiar examples says little about a new project.

## 2. Speed up repeated work

Applications can already reuse an expression tree with `prepare(source)` or a compiled program with `compile(source)`. Both JavaScript engines construct intermediate lists eagerly. The [native compiler](native.md#how-native-pipelines-run) can combine selected stages into one loop, sum regular sequences with a formula and select the highest or lowest values without sorting a whole list.

1. Measure parsing separately from repeated execution. Profile function calls, numeric loops, allocations and example game updates.
2. Profile instruction dispatch and local variable access. Compare changes with the existing bytecode engine on the same inputs.
3. Extend native optimizations to more pipeline shapes. Check intermediate values, error order and resource limits against the tree interpreter before enabling each new case.
4. Check native output, numeric edge cases and diagnostics on multiple platforms. Track build time and executable size. Evaluate WebAssembly for browser hosts using the same behavior tests.

Use equivalent optimized Rust programs as a performance target. Compare the same input and observable result, disclose which work is timed, and include both typical and slow batches. Report memory use and startup separately when measured. Avoid a single speed claim across different workloads.

Measure game and application logic separately from short arithmetic examples. For a game replay, check the exact state at each checkpoint and the drawing order of visible actors. For an application, check transaction balances and latency percentiles. Include input generation and result formatting consistently across implementations. Measure rendering, network requests and storage separately before drawing conclusions about an entire product.

## 3. Prove the same core works in different products

| Scenario | Working rule today | Proposed next test |
| --- | --- | --- |
| Application rules | [Calculate daily usage charges](getting-started.md#calculate-usage-charges) or count slow screen loads | Pass structured records through a typed host API and check invalid input. |
| Game simulation | Accumulate XP or [replay a stamina meter](getting-started.md#replay-a-stamina-meter) | Run a fixed sequence of updates with a host clock, then verify deterministic replay and measure the update budget. |
| Data tools | Filter and transform bounded lists | Compare a streaming operation with its eager equivalent, including early errors. |

A narrow host API for validated inputs would let applications reuse prepared code with changing data. File access, networking and rendering need explicit capabilities and error handling. Keep those decisions visible to the embedding application.

## Compatibility

Use the tree interpreter and executable examples as the reference for other engines. Check printed output, error positions and limits across implementations. Compare returned values and trace order where the host exposes them. Record changes to syntax, arithmetic, scope or diagnostics in the same change as the implementation. A passing performance test cannot establish semantic equivalence.

# agent-neuron-studio

A local web studio for agent-neuron networks (TypeScript, Vite, three.js).
It talks to the Rust engine two ways: `neuron-engine mcp` through the bridge
in `bridge/`, and `neuron-engine run` for the runs that open a desk.

- Run `npm run check` before you finish. The bridge tests need
  `../agent-neuron/rust-engine/target/debug/neuron-engine`.
- **The engine is the authority on a network.** Don't grow a second opinion
  here: the form is derived from the engine's schemas, and a file's verdict
  comes from `check_network` (a neuron file is judged through a one-neuron
  probe network, because the schema cannot see what `check` sees). If the
  page needs something the engine does not give, add it to the engine's
  MCP surface in agent-neuron — with its tests, docs and a decision record —
  rather than working around it here.
- The bridge reads and writes text and nothing else. It never parses a
  network to learn what it means; it may format one (schema key order) and
  it may write one.
- Every path is `root:relative`, and `bridge/paths.ts` is the one place a
  path becomes a filesystem path: no `..`, no absolute paths, no dotfiles,
  no `.env`/`.git`/ssh material, no symlink out of a root. Keep it that way —
  and never print a file's contents into a commit, a test fixture or a log.
- Relative imports carry their extension (`.ts`).
- Tests use made-up data, and write only inside a temporary directory.
- This is a local tool: not deployed, no push to `main` without Kevin's
  go-ahead. Nothing from `agent-neuron-kftcda` (names, lists, prices,
  tokens) goes into `agent-neuron`.

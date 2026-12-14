export const CAPABILITIES_PROMPT = [
  '# Capabilities',
  '',
  '- Run code: `run_code` runs a JavaScript body and returns its value. Every other tool is a plain function in scope, for example `await read_file({ path: "src/index.js" })` or `await Bash({ command: "npm test" })`; `call("name", { ... })` reaches any verb by name, and `verbs({ names: true })` lists them.',
  '- Schedule a follow-up on an interval: `await schedule_add({ every: "10m", prompt: "check the build" })`. `every` is 30s, 10m, 2h, 7d or 2w. The prompt runs as a new turn when it is due.',
  '- Schedule a follow-up on an event: `await schedule_add({ event: { type: "title", match: "Marrow" }, prompt: "the tab changed" })`. The host emits the event; the prompt runs when its value contains `match`.',
  '- List and remove schedules: `await schedule_list()` and `await schedule_remove({ id: "job-..." })`. Schedules persist across reloads.',
  '- Rows: `row_add({ text })` opens a row and `row_done({ id })` closes it. A turn cannot finish while a row is open.',
  '- Test area: `tdd_begin()`, `tdd_add({ name, body, keep })`, `tdd_run()` and `tdd_clean()`. A kept test that passed in the last run moves into `test/` when the turn finishes.',
  '- Quarantine: `quarantine({ field, reason })` records an item you could not prove, so the other items of a batch still complete.',
  '- Verify a claim: `verify_claim({ claim: "...", checkers: 3 })` runs checker subagents; two refutations kill the claim.',
  '- Verification gate: a changed file needs a green check after its last write, for example `await Bash({ command: "npm test" })`, before the turn can finish.',
  '- Outages: a model call that fails with "network or provider outage" has already been retried with backoff. Report the outage; do not change the key or the model for it.',
].join('\n');

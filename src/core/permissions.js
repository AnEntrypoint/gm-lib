const GATED = {
  yolo: [],
  auto: ['Bash', 'run_code'],
  ask: ['Bash', 'run_code', 'write_file', 'edit_file'],
};

export const PERMISSION_MODES = Object.keys(GATED);

const describe = (name, input = {}) => `${name} ${input.command ?? input.path ?? input.id ?? input.name ?? ''}`.trim().slice(0, 120);

export const createPermissions = ({ ask, mode = 'yolo' } = {}) => {
  const state = { mode: GATED[mode] ? mode : 'yolo', allow: new Set(), ran: 0, denied: [] };
  const gated = (tool) => GATED[state.mode].includes(tool.name) || (Array.isArray(tool.gatedIn) && tool.gatedIn.includes(state.mode));
  let asking = Promise.resolve();
  const decide = async ({ name }, input) => {
    if (state.allow.has(name)) return true;
    const answer = String(await ask(`Allow ${describe(name, input)}? y = yes, a = always allow ${name}, anything else = no`)).trim().toLowerCase();
    if (answer === 'a') state.allow.add(name);
    return answer === 'y' || answer === 'a';
  };
  const allowed = async (tool, input) => {
    if (!gated(tool) || state.allow.has(tool.name)) return true;
    if (typeof ask !== 'function') return false;
    const answer = asking.then(() => decide(tool, input));
    asking = answer.catch(() => false);
    return answer;
  };
  return {
    get mode() {
      return state.mode;
    },
    set mode(next) {
      if (!GATED[next]) throw new Error(`permission mode must be one of ${PERMISSION_MODES.join(', ')}`);
      state.mode = next;
    },
    allow: state.allow,
    tally: () => ({ ran: state.ran, denied: [...state.denied] }),
    wrap: (tools) => {
      for (const tool of tools) {
        const run = tool.execute;
        tool.execute = async (input, context) => {
          if (await allowed(tool, input)) {
            state.ran += 1;
            return run(input, context);
          }
          state.denied.push(describe(tool.name, input));
          throw new Error(`permission denied: ${describe(tool.name, input)} was not allowed in ${state.mode} mode`);
        };
      }
      return tools;
    },
  };
};

export const CATEGORIES = Object.freeze(['general', 'session', 'account', 'model', 'appearance', 'security', 'workspace', 'media', 'agents', 'extensions', 'product']);

const CATEGORY_LABELS = Object.freeze({
  general: 'General',
  session: 'Session',
  account: 'Account',
  model: 'Model',
  appearance: 'Appearance',
  security: 'Security',
  workspace: 'Workspace',
  media: 'Media',
  agents: 'Agents',
  extensions: 'Extensions',
  product: 'Product',
});

export const categoryLabel = (category) => CATEGORY_LABELS[category];

const RAW_COMMANDS = [
  {command:"/help", aliases:["/h","/?"], aliasCompletion:true, help:"/help", description:"show available slash commands", category:"general", welcome:true, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"help", supported:true},
  {command:"/new", aliases:["/clear"], aliasCompletion:true, help:"/new [name] (/clear)", description:"start a fresh session", category:"session", welcome:true, hasArgs:false, requiresArgs:false, payload:true, credential:false, handler:"new_session", supported:true},
  {command:"/reset", aliases:[], aliasCompletion:true, help:"/reset", description:"reset the current session context", category:"session", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"reset_session", supported:true},
  {command:"/resume", aliases:["/sessions","/continue"], aliasCompletion:true, help:"/resume [id|name] (/sessions, /continue)", description:"resume a saved session", category:"session", welcome:false, hasArgs:false, requiresArgs:false, payload:true, credential:false, handler:"resume_session", supported:true},
  {command:"/launch", aliases:[], aliasCompletion:true, help:"/launch [profile]", description:"start another gm instance on this host", category:"session", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"launch_instance", supported:false, unsupportedReason:"starts another gm process; a browser tab has no child processes"},
  {command:"/close", aliases:[], aliasCompletion:true, help:"/close", description:"close the gm instance on screen", category:"session", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"close_instance", supported:false, unsupportedReason:"there is no second instance to close in a browser tab"},
  {command:"/agents", aliases:[], aliasCompletion:true, help:"/agents", description:"list the open agents and switch to one", category:"session", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"show_agents", supported:false, unsupportedReason:"the in-page terminal runs one agent"},
  {command:"/rename", aliases:["/title"], aliasCompletion:true, help:"/rename [title] (/title)", description:"show or set the session title", category:"session", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"rename_session", supported:false, unsupportedReason:"not implemented in gm yet"},
  {command:"/fork", aliases:[], aliasCompletion:true, help:"/fork [copy]", description:"fork the session before a prompt, or copy it whole without switching", category:"session", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"fork_session", supported:false, unsupportedReason:"not implemented in gm yet"},
  {command:"/login", aliases:[], aliasCompletion:true, help:"/login", description:"choose the model provider and how it signs in", category:"account", welcome:false, hasArgs:true, requiresArgs:false, payload:false, credential:false, handler:"login", supported:false, unsupportedReason:"sign-in is done in the settings panel"},
  {command:"/logout", aliases:["/disconnect"], aliasCompletion:true, help:"/logout [vercel|codex|grok]", description:"sign out of a provider session; with several sign-ins and no name, pick one", category:"account", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"logout", supported:false, unsupportedReason:"sign-in is done in the settings panel"},
  {command:"/provider", aliases:["/setup","/providers"], aliasCompletion:false, help:"/provider [refresh]", description:"choose the model provider and how it signs in, or refresh its model list", category:"account", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"provider", supported:false, unsupportedReason:"the provider is chosen in the settings panel"},
  {command:"/stats", aliases:[], aliasCompletion:true, help:"/stats", description:"show terminal rendering counters", category:"account", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"stats", supported:false, unsupportedReason:"terminal rendering counters are not collected in the page"},
  {command:"/usage", aliases:["/cost"], aliasCompletion:true, help:"/usage (/cost)", description:"show your provider's usage and spend", category:"account", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"usage", supported:true},
  {command:"/status", aliases:[], aliasCompletion:true, help:"/status", description:"show runtime configuration, session tokens and the session ID", category:"general", welcome:true, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"status", supported:true},
  {command:"/image", aliases:["/img"], aliasCompletion:true, help:"/image <path> (/img)", description:"attach an image by path", category:"media", welcome:false, hasArgs:true, requiresArgs:true, payload:true, credential:false, handler:"image", supported:false, unsupportedReason:"image attachments are not wired into the in-page agent"},
  {command:"/images", aliases:[], aliasCompletion:true, help:"/images [clear]", description:"manage pending image attachments", category:"media", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"images", supported:false, unsupportedReason:"image attachments are not wired into the in-page agent"},
  {command:"/model", aliases:[], aliasCompletion:true, help:"/model <id-or-query>", description:"choose what model and reasoning effort to use", category:"model", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"model", supported:true},
  {command:"/effort", aliases:["/thinking"], aliasCompletion:true, help:"/effort [level]", description:"choose the reasoning effort for the current model", category:"model", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"effort", supported:true},
  {command:"/permissions", aliases:["/permission","/allowed-tools"], aliasCompletion:false, help:"/permissions [ask|auto|full-access|reset] (/permission opens the mode picker)", description:"choose what gm is allowed to do", category:"security", welcome:true, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"permissions", supported:true},
  {command:"/auto", aliases:[], aliasCompletion:true, help:"/auto", description:"choose a permission mode, starting on Never Ask", category:"security", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"auto_mode", supported:true},
  {command:"/yolo", aliases:["/yes"], aliasCompletion:false, help:"/yolo", description:"choose a permission mode, starting on Ask When Needed", category:"security", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"yolo_mode", supported:true},
  {command:"/allowlist", aliases:[], aliasCompletion:true, help:"/allowlist [view [effective|workspace|global]|[workspace|global] add|remove|reset ...]", description:"manage trusted commands, tools, and URLs", category:"security", welcome:true, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"allowlist", supported:false, unsupportedReason:"not implemented in gm yet"},
  {command:"/undo", aliases:[], aliasCompletion:true, help:"/undo [count]", description:"undo the latest tracked file operation, or withdraw the last count prompts", category:"session", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"undo", supported:false, unsupportedReason:"not implemented in gm yet"},
  {command:"/mcp", aliases:[], aliasCompletion:true, help:"/mcp [list|show|add|remove|login|logout|approve|reject]", description:"manage MCP servers and their logins", category:"extensions", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"mcp", supported:false, unsupportedReason:"MCP servers are native processes"},
  {command:"/mcp-config", aliases:[], aliasCompletion:true, help:"/mcp-config [login NAME|request]", description:"configure MCP servers and handle MCP OAuth login", category:"extensions", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"mcp_config", supported:false, unsupportedReason:"MCP servers are native processes"},
  {command:"/skills", aliases:[], aliasCompletion:true, help:"/skills [list|add|install|show|create|remove|path] [name|url|path] ($ opens skill search)", description:"browse and manage skills", category:"extensions", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"skills", supported:false, unsupportedReason:"skills are read from the native filesystem"},
  {command:"/plugins", aliases:["/plugin"], aliasCompletion:false, help:"/plugins [list|reload|enable ID|disable ID|remove ID|mcp enable|disable ID SERVER|option ID KEY VALUE|validate PATH [strict]|dir PATH]", description:"list, enable, disable, remove, and reload plugins", category:"extensions", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"plugins", supported:false, unsupportedReason:"plugins are native packages"},
  {command:"/copy", aliases:[], aliasCompletion:true, help:"/copy [N]", description:"copy the last assistant response, or the N-th latest", category:"session", welcome:false, hasArgs:false, requiresArgs:false, payload:true, credential:false, handler:"copy", supported:true},
  {command:"/feedback", aliases:["/bug","/share"], aliasCompletion:true, help:"/feedback", description:"open the gm feedback form", category:"product", welcome:true, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"feedback", supported:false, unsupportedReason:"there is no gm feedback form for the in-page terminal"},
  {command:"/trace", aliases:[], aliasCompletion:true, help:"/trace", description:"copy a private diagnostic trace", category:"product", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"trace", supported:false, unsupportedReason:"diagnostic traces are written by the native binary"},
  {command:"/compact", aliases:[], aliasCompletion:true, help:"/compact [instruction]", description:"summarize context into a fresh window", category:"session", welcome:false, hasArgs:false, requiresArgs:false, payload:true, credential:false, handler:"compact", supported:false, unsupportedReason:"not implemented in gm yet"},
  {command:"/export-md", aliases:["/export"], aliasCompletion:true, help:"/export-md [path] (/export)", description:"export this session as Markdown", category:"session", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"export_md", supported:false, unsupportedReason:"not implemented in gm yet"},
  {command:"/settings", aliases:["/config"], aliasCompletion:true, help:"/settings [key=value ...|--help|startup-scrollback [on|off]] (/config)", description:"browse and update settings", category:"appearance", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"settings", supported:false, unsupportedReason:"not implemented in gm yet"},
  {command:"/credits", aliases:["/balance"], aliasCompletion:true, help:"/credits (/balance)", description:"show gateway credits balance", category:"account", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:true, handler:"credits", supported:false, unsupportedReason:"gateway credits need the native credential store"},
  {command:"/paste", aliases:[], aliasCompletion:true, help:"/paste", description:"attach an image from the clipboard when supported", category:"media", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"paste", supported:false, unsupportedReason:"clipboard images are not readable from the terminal"},
  {command:"/fast", aliases:[], aliasCompletion:true, help:"/fast [on|off]", description:"toggle Fast mode when supported", category:"model", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"fast", supported:false, unsupportedReason:"Fast mode is a native provider feature"},
  {command:"/ultrafast", aliases:[], aliasCompletion:true, help:"/ultrafast [on|off|status]", description:"request Ultrafast mode when supported", category:"model", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"ultrafast", supported:false, unsupportedReason:"Ultrafast mode is a native provider feature"},
  {command:"/statusline", aliases:[], aliasCompletion:true, help:"/statusline [context|session|workspace]", description:"toggle status line segments", category:"appearance", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"statusline", supported:false, unsupportedReason:"not implemented in gm yet"},
  {command:"/sound", aliases:[], aliasCompletion:true, help:"/sound [on|off|max]", description:"toggle sounds and terminal bells", category:"appearance", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"notifications", supported:false, unsupportedReason:"a browser tab cannot ring the terminal bell"},
  {command:"/add-dir", aliases:["/workspace"], aliasCompletion:true, help:"/add-dir [list|PATH|remove PATH|clear] (/workspace)", description:"manage additional workspace directories", category:"workspace", welcome:true, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"workspace", supported:false, unsupportedReason:"the workspace is a fixed OPFS tree"},
  {command:"/shell", aliases:[], aliasCompletion:true, help:"/shell reload", description:"reload shell startup files for commands", category:"workspace", welcome:false, hasArgs:true, requiresArgs:true, payload:true, credential:false, handler:"shell", supported:false, unsupportedReason:"there is no login shell to reload"},
  {command:"/version", aliases:[], aliasCompletion:true, help:"/version", description:"show the gm version", category:"general", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"version", supported:true},
  {command:"/parity", aliases:[], aliasCompletion:true, help:"/parity <1-10> --json", description:"run one local parity item and print its JSON report", category:"workspace", welcome:false, hasArgs:true, requiresArgs:true, payload:true, credential:false, handler:"parity", supported:false, unsupportedReason:"parity items run the native binary"},
  {command:"/tower", aliases:[], aliasCompletion:true, help:"/tower [status|teardown|on|off|BASE-BRANCH]", description:"report experimental Tower status, turn Tower mode on or off, tear it down, or turn it on with a base branch", category:"workspace", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"tower", supported:false, unsupportedReason:"Tower mode needs git worktrees and child processes"},
  {command:"/export-debug-zip", aliases:[], aliasCompletion:true, help:"/export-debug-zip", description:"write this session and its logs to a debug zip archive", category:"session", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"export_debug_zip", supported:false, unsupportedReason:"the native binary writes the debug archive"},
  {command:"/import-sessions", aliases:[], aliasCompletion:true, help:"/import-sessions", description:"import recent Claude Code and Codex sessions", category:"session", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"import_sessions", supported:false, unsupportedReason:"Claude Code and Codex sessions live on the native filesystem"},
  {command:"/tasks", aliases:["/task","/bashes"], aliasCompletion:true, help:"/tasks [id] (/task, /bashes)", description:"list background tasks and their state, or show one task", category:"session", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"tasks", supported:false, unsupportedReason:"there are no native background tasks"},
  {command:"/experiments", aliases:["/experimental"], aliasCompletion:true, help:"/experiments [flag on|off] (/experimental)", description:"pick an experimental feature flag to toggle, or turn one on or off by name", category:"workspace", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"experiments", supported:false, unsupportedReason:"experimental flags belong to the native binary"},
  {command:"/theme", aliases:[], aliasCompletion:true, help:"/theme [name]", description:"show or set the terminal theme", category:"appearance", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"theme", supported:false, unsupportedReason:"not implemented in gm yet"},
  {command:"/plan", aliases:[], aliasCompletion:true, help:"/plan [on|off|clear|description]", description:"toggle plan mode, set it with on, off or clear, or start it with a request", category:"session", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"plan", supported:false, unsupportedReason:"not implemented in gm yet"},
  {command:"/rewind", aliases:["/checkpoint"], aliasCompletion:true, help:"/rewind [code|conversation] (/checkpoint)", description:"go back to before an earlier prompt: restore tracked file edits, the conversation, or both", category:"session", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"rewind", supported:false, unsupportedReason:"not implemented in gm yet"},
  {command:"/init", aliases:[], aliasCompletion:true, help:"/init [focus]", description:"create or update this project's AGENTS.md", category:"workspace", welcome:false, hasArgs:false, requiresArgs:false, payload:true, credential:false, handler:"init", supported:false, unsupportedReason:"not implemented in gm yet"},
  {command:"/diff", aliases:[], aliasCompletion:true, help:"/diff", description:"show the uncommitted changes in the working tree", category:"workspace", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"diff", supported:false, unsupportedReason:"not implemented in gm yet"},
  {command:"/memory", aliases:[], aliasCompletion:true, help:"/memory", description:"list the instruction files gm loads for this workspace", category:"workspace", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"memory", supported:false, unsupportedReason:"not implemented in gm yet"},
  {command:"/hooks", aliases:[], aliasCompletion:true, help:"/hooks", description:"list the configured hooks", category:"extensions", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"hooks", supported:false, unsupportedReason:"hooks run native commands"},
  {command:"/doctor", aliases:["/checkup"], aliasCompletion:true, help:"/doctor (/checkup)", description:"run local health and preflight checks", category:"product", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"doctor", supported:false, unsupportedReason:"preflight checks inspect the native host"},
  {command:"/loop", aliases:["/proactive"], aliasCompletion:true, help:"/loop [interval] <prompt> (/proactive)", description:"run a prompt on a recurring interval while gm stays open", category:"session", welcome:false, hasArgs:true, requiresArgs:true, payload:true, credential:false, handler:"loop", supported:false, unsupportedReason:"not implemented in gm yet"},
  {command:"/branch", aliases:[], aliasCompletion:true, help:"/branch [name]", description:"copy this conversation into a new session and switch to it", category:"session", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"branch", supported:false, unsupportedReason:"not implemented in gm yet"},
  {command:"/context", aliases:[], aliasCompletion:true, help:"/context", description:"show how full the context window is, as a grid with a suggestion", category:"session", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"context", supported:true},
  {command:"/autocompact", aliases:[], aliasCompletion:true, help:"/autocompact [percent]", description:"show or set how full the context gets before automatic compaction", category:"session", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"autocompact", supported:false, unsupportedReason:"not implemented in gm yet"},
  {command:"/keybindings", aliases:[], aliasCompletion:true, help:"/keybindings", description:"create ~/.gm/keybindings.json if it is missing, apply it, and report its problems", category:"appearance", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"keybindings", supported:false, unsupportedReason:"there is no ~/.gm/keybindings.json in a browser tab"},
  {command:"/output-style", aliases:[], aliasCompletion:true, help:"/output-style [name]", description:"list the output styles or switch this session to one", category:"appearance", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"output_style", supported:false, unsupportedReason:"not implemented in gm yet"},
  {command:"/secondary-model", aliases:["/subagent-model"], aliasCompletion:true, help:"/secondary-model [MODEL|off] (/subagent-model)", description:"show or set the model new subagents use by default", category:"model", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"secondary_model", supported:false, unsupportedReason:"there are no native subagents to configure"},
  {command:"/editor", aliases:[], aliasCompletion:true, help:"/editor [command]", description:"write the next message in an external editor, or name the editor to use", category:"appearance", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"editor", supported:false, unsupportedReason:"there is no external editor in a browser tab"},
  {command:"/reload", aliases:[], aliasCompletion:true, help:"/reload", description:"read settings again and apply UI preferences, the tower flag, the secondary model and skills", category:"workspace", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"reload", supported:false, unsupportedReason:"there are no settings files to read again"},
  {command:"/reload-tui", aliases:[], aliasCompletion:true, help:"/reload-tui", description:"read settings again and apply only the UI preferences", category:"appearance", welcome:false, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"reload_tui", supported:false, unsupportedReason:"there are no settings files to read again"},
  {command:"/btw", aliases:[], aliasCompletion:true, help:"/btw <question>", description:"ask a side question about this session without adding it to the conversation", category:"session", welcome:false, hasArgs:true, requiresArgs:true, payload:true, credential:false, handler:"side_question", supported:false, unsupportedReason:"not implemented in gm yet"},
  {command:"/swarm", aliases:[], aliasCompletion:true, help:"/swarm [on|off|TASK]", description:"toggle swarm mode, or run one task in swarm mode", category:"session", welcome:false, hasArgs:true, requiresArgs:false, payload:true, credential:false, handler:"swarm", supported:false, unsupportedReason:"swarm mode starts native subagent processes"},
  {command:"/exit", aliases:["/quit","/q"], aliasCompletion:true, help:"/exit", description:"exit the interactive shell", category:"general", welcome:true, hasArgs:false, requiresArgs:false, payload:false, credential:false, handler:"quit", supported:true}
];

export const COMMANDS = Object.freeze(RAW_COMMANDS.map((entry) => Object.freeze({ ...entry, aliases: Object.freeze(entry.aliases) })));

export const KEYBOARD_SHORTCUTS = Object.freeze([
  Object.freeze({ keys: 'Shift-Tab', description: 'Toggle plan mode' }),
  Object.freeze({ keys: '/editor', description: 'Write in external editor ($VISUAL / $EDITOR)' }),
  Object.freeze({ keys: 'Ctrl-O', description: 'Toggle tool output / compaction summary expansion' }),
  Object.freeze({ keys: 'Ctrl-S', description: 'Steer — inject a follow-up during streaming' }),
  Object.freeze({ keys: 'Shift-Enter / Ctrl-J', description: 'Insert newline' }),
  Object.freeze({ keys: 'Ctrl-C', description: 'Interrupt stream / clear input' }),
  Object.freeze({ keys: 'Ctrl-D', description: 'Exit (on empty input)' }),
  Object.freeze({ keys: 'Esc', description: 'Close dialogs / interrupt streaming' }),
  Object.freeze({ keys: '↑ / ↓', description: 'Browse input history' }),
  Object.freeze({ keys: 'Enter', description: 'Submit' }),
]);

export const INLINE_PICKER_COLUMN_GAP = 4;
export const HELP_MAX_VISIBLE_ITEMS = 20;

const TIERS = Object.freeze({ fuzzy: 0, words: 1, substring: 2, prefix: 3, exact: 4 });
const RANKED_FIELD_LIMIT = 8;
const MAX_FUZZY_CHARS = 64;
const WHITESPACE = ' \t\r\n';
const ASCII_WHITESPACE = ' \t\n\v\f\r';

const trimBoth = (text, set) => trimEnd(trimStart(text, set), set);

function trimStart(text, set) {
  let index = 0;
  while (index < text.length && set.includes(text[index])) index += 1;
  return text.slice(index);
}

function trimEnd(text, set) {
  let end = text.length;
  while (end > 0 && set.includes(text[end - 1])) end -= 1;
  return text.slice(0, end);
}

const codePoints = (text) => Array.from(text, (char) => char.codePointAt(0));
const isAsciiDigit = (cp) => cp >= 48 && cp <= 57;
const isAsciiAlpha = (cp) => (cp >= 65 && cp <= 90) || (cp >= 97 && cp <= 122);
const isWordChar = (cp) => cp >= 0x80 || isAsciiDigit(cp) || isAsciiAlpha(cp);
const lowerAscii = (cp) => (cp >= 65 && cp <= 90 ? cp + 32 : cp);

function sameChar(a, b) {
  if (a < 0x80 && b < 0x80) return lowerAscii(a) === lowerAscii(b);
  return a === b;
}

function skipSeparators(cps, index) {
  let position = index;
  while (position < cps.length && !isWordChar(cps[position])) position += 1;
  return position;
}

function isWordStart(cps, previous, index) {
  if (!isWordChar(cps[index])) return false;
  if (previous === null) return true;
  if (!isWordChar(cps[previous])) return true;
  return isAsciiDigit(cps[previous]) !== isAsciiDigit(cps[index]);
}

function matchAt(haystack, start, needle) {
  if (start + needle.length > haystack.length) return null;
  for (let n = 0; n < needle.length; n += 1) {
    if (!sameChar(haystack[start + n], needle[n])) return null;
  }
  return start + needle.length;
}

function contains(haystack, needle) {
  for (let start = 0; start + needle.length <= haystack.length; start += 1) {
    if (matchAt(haystack, start, needle) !== null) return true;
  }
  return false;
}

function runAt(field, start, word) {
  let f = start;
  let w = skipSeparators(word, 0);
  while (w < word.length) {
    f = skipSeparators(field, f);
    if (f >= field.length) return false;
    if (!sameChar(field[f], word[w])) return false;
    f += 1;
    w = skipSeparators(word, w + 1);
  }
  return true;
}

function containsRun(field, word) {
  const first = skipSeparators(word, 0);
  for (let start = 0; start < field.length; start += 1) {
    if (sameChar(field[start], word[first]) && runAt(field, start, word)) return true;
  }
  return false;
}

function anchoredStart(field, word, first) {
  let previous = null;
  for (let f = 0; f < field.length; f += 1) {
    const anchored = isWordStart(field, previous, f) && sameChar(field[f], word[first]);
    previous = f;
    if (anchored) return f + 1;
  }
  return -1;
}

function containsWordStartSubsequence(field, word) {
  const first = skipSeparators(word, 0);
  let f = anchoredStart(field, word, first);
  if (f < 0) return false;
  let w = skipSeparators(word, first + 1);
  while (w < word.length) {
    while (f < field.length && !sameChar(field[f], word[w])) f += 1;
    if (f >= field.length) return false;
    f += 1;
    w = skipSeparators(word, w + 1);
  }
  return true;
}

function wholeQueryTier(field, text) {
  if (field.kind !== 'text') {
    const end = matchAt(field.cps, 0, text);
    if (end !== null) return end === field.cps.length ? 'exact' : 'prefix';
  }
  return contains(field.cps, text) ? 'substring' : null;
}

function wholeQueryMatch(text, fields) {
  let best = null;
  for (let index = 0; index < fields.length; index += 1) {
    const tier = wholeQueryTier(fields[index], text);
    if (tier === null) continue;
    if (best === null || TIERS[tier] > TIERS[best.tier]) best = { tier, field: index };
    if (tier === 'exact') break;
  }
  return best;
}

function bestWordMatch(word, isWholeQuery, fields) {
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index];
    const found = field.kind === 'text' ? !isWholeQuery && contains(field.cps, word) : containsRun(field.cps, word);
    if (found) return { tier: 'words', field: index };
  }
  for (let index = 0; index < fields.length; index += 1) {
    if (fields[index].kind === 'text') continue;
    if (containsWordStartSubsequence(fields[index].cps, word)) return { tier: 'fuzzy', field: index };
  }
  return null;
}

function wordsMatch(text, fields) {
  let tier = 'words';
  let fieldIndex = Infinity;
  let sawWord = false;
  const total = text.length;
  const words = [];
  let current = [];
  for (const cp of text) {
    if (WHITESPACE.includes(String.fromCodePoint(cp))) {
      if (current.length) words.push(current);
      current = [];
    } else {
      current.push(cp);
    }
  }
  if (current.length) words.push(current);
  for (const word of words) {
    if (skipSeparators(word, 0) === word.length) continue;
    sawWord = true;
    const found = bestWordMatch(word, word.length === total, fields);
    if (found === null) return null;
    if (found.tier === 'fuzzy') tier = 'fuzzy';
    fieldIndex = Math.min(fieldIndex, found.field);
  }
  return sawWord ? { tier, field: fieldIndex } : null;
}

export function fuzzyMatch(query, fields) {
  const text = trimBoth(query, WHITESPACE);
  if (text.length === 0) return { tier: 'exact', field: 0 };
  const prepared = fields.map((field) => ({ kind: field.kind === 'text' ? 'text' : 'name', cps: codePoints(field.text) }));
  const needle = codePoints(text);
  const whole = wholeQueryMatch(needle, prepared);
  if (whole) return whole;
  if (needle.length > MAX_FUZZY_CHARS) return null;
  return wordsMatch(needle, prepared);
}

const rankBucket = (found) => TIERS[found.tier] * RANKED_FIELD_LIMIT + (RANKED_FIELD_LIMIT - 1 - found.field);

export function rankMatches(count, matchAt) {
  const entries = [];
  for (let position = 0; position < count; position += 1) {
    const found = matchAt(position);
    if (found) entries.push({ position, found, bucket: rankBucket(found) });
  }
  entries.sort((a, b) => b.bucket - a.bucket || a.position - b.position);
  return entries;
}

export function filterMatches(count, matchAt) {
  const found = [];
  for (let position = 0; position < count; position += 1) {
    const match = matchAt(position);
    if (match) found.push({ position, match });
  }
  const floor = found.some((entry) => TIERS[entry.match.tier] >= TIERS.substring) ? TIERS.substring : TIERS.fuzzy;
  return found.filter((entry) => TIERS[entry.match.tier] >= floor).map((entry) => entry.position);
}

function matchesCommandToken(input, command) {
  if (input === command) return true;
  if (input.length === 0) return false;
  const last = input[input.length - 1];
  if (last !== ' ' && last !== '\t') return false;
  return trimEnd(input, ' \t') === command;
}

export function lookupCommand(token) {
  for (const command of COMMANDS) {
    if (matchesCommandToken(token, command.command)) return command;
    if (command.aliases.some((alias) => matchesCommandToken(token, alias))) return command;
  }
  return null;
}

export function matchedSlashPrefix(input, command) {
  const startsWithToken = (token) => input.startsWith(token) && (input.length === token.length || input[token.length] === ' ' || input[token.length] === '\t');
  if (startsWithToken(command.command)) return command.command;
  return command.aliases.find(startsWithToken) ?? null;
}

const isBareExit = (text) => trimBoth(text, WHITESPACE).toLowerCase() === 'exit';

function completionFields(command) {
  const names = command.aliasCompletion ? [command.command, ...command.aliases] : [command.command];
  return names.slice(0, RANKED_FIELD_LIMIT).map((text) => ({ text }));
}

function rankedCommands(prefix) {
  return rankMatches(COMMANDS.length, (position) => fuzzyMatch(prefix, completionFields(COMMANDS[position]))).map((entry) => ({
    command: COMMANDS[entry.position],
    text: completionFields(COMMANDS[entry.position])[entry.found.field].text,
  }));
}

export function matchedCompletionCommand(command, prefix) {
  const fields = completionFields(command);
  const found = fuzzyMatch(prefix, fields);
  return found ? fields[found.field].text : null;
}

export function firstSlashCompletion(prefix) {
  if (prefix.length === 0 || prefix[0] !== '/') return null;
  for (const command of COMMANDS) {
    if (command.command.startsWith(prefix) && command.command.length > prefix.length) return command.command;
    if (!command.aliasCompletion) continue;
    const alias = command.aliases.find((candidate) => candidate.startsWith(prefix) && candidate.length > prefix.length);
    if (alias) return alias;
  }
  return null;
}

export function slashCompletionPrefix(input) {
  const prefix = trimStart(input, WHITESPACE);
  if (prefix.length === 0 || prefix[0] !== '/') return null;
  const end = prefix.search(/[ \t\r\n]/);
  if (end < 0) return prefix;
  const command = lookupCommand(prefix.slice(0, end));
  if (!command) return prefix;
  return command.hasArgs ? prefix : null;
}

const STATUSLINE_ARGS = ['/statusline context', '/statusline session', '/statusline workspace'];
const SOUND_ARGS = ['/sound on', '/sound off', '/sound max'];
const PERMISSIONS_ARGS = ['/permissions ask', '/permissions auto', '/permissions remember', '/permissions revoke', '/permissions full-access', '/permissions reset'];
const ADD_DIR_ARGS = ['/add-dir list', '/add-dir add', '/add-dir remove', '/add-dir clear'];
const ALLOWLIST_ACTIONS = ['/allowlist view', '/allowlist add', '/allowlist remove', '/allowlist reset', '/allowlist workspace', '/allowlist global'];
const ALLOWLIST_VIEW = ['/allowlist view effective', '/allowlist view workspace', '/allowlist view global'];
const ALLOWLIST_SCOPED_ACTIONS = ['add', 'remove', 'reset'];
const ALLOWLIST_KINDS = ['command', 'tool', 'url', 'web-fetch-domain'];
const ALLOWLIST_RESET_SCOPES = ['commands', 'tools', 'urls', 'web-fetch-domains', 'all'];
const ALLOWLIST_TOOLS = ['read_file', 'write_file', 'edit_file', 'glob_files', 'grep_files', 'skill', 'install_skill', 'subagent'];

const allowlistBase = (scope) => (scope ? `/allowlist ${scope}` : '/allowlist');
const allowlistKinds = (scope, verb) => ALLOWLIST_KINDS.map((kind) => `${allowlistBase(scope)} ${verb} ${kind}`);
const allowlistTools = (scope, verb) => ALLOWLIST_TOOLS.map((tool) => `${allowlistBase(scope)} ${verb} tool ${tool}`);
const allowlistResets = (scope) => ALLOWLIST_RESET_SCOPES.map((item) => `${allowlistBase(scope)} reset ${item}`);

function argPrefix(prefix, command, trimAll) {
  if (!prefix.startsWith(command) || prefix.length === command.length) return null;
  const boundary = prefix[command.length];
  if (boundary !== ' ' && boundary !== '\t') return null;
  const rest = prefix.slice(command.length);
  return trimAll ? trimBoth(rest, ' \t') : trimStart(rest, ' \t');
}

function splitAllowlistQuery(query) {
  const trimmed = trimStart(query, ' \t');
  const index = trimmed.search(/[ \t]/);
  if (index < 0) return { word: trimmed, rest: '', hasRest: false };
  return { word: trimmed.slice(0, index), rest: trimStart(trimmed.slice(index + 1), ' \t'), hasRest: true };
}

function allowlistToolQuery(query) {
  const split = splitAllowlistQuery(query);
  if (!split.hasRest) return null;
  return split.word.toLowerCase() === 'tool' ? split.rest : null;
}

function scopedVerbState(scope, split) {
  const base = allowlistBase(scope);
  const verb = split.word.toLowerCase();
  if (verb === 'add' || verb === 'remove') {
    const toolQuery = allowlistToolQuery(split.rest);
    if (toolQuery !== null) return { list: allowlistTools(scope, verb), offset: `${base} ${verb} tool `.length, query: toolQuery };
    return { list: allowlistKinds(scope, verb), offset: `${base} ${verb} `.length, query: split.rest };
  }
  if (verb === 'reset') return { list: allowlistResets(scope), offset: `${base} reset `.length, query: split.rest };
  return null;
}

function scopedAllowlistState(scope, query) {
  const split = splitAllowlistQuery(query);
  const base = allowlistBase(scope);
  if (!split.hasRest) return { list: ALLOWLIST_SCOPED_ACTIONS.map((action) => `${base} ${action}`), offset: `${base} `.length, query: split.word };
  return scopedVerbState(scope, split) ?? { list: [], offset: `${base} `.length, query: '' };
}

function allowlistState(query) {
  const split = splitAllowlistQuery(query);
  if (!split.hasRest) return { list: ALLOWLIST_ACTIONS, offset: '/allowlist '.length, query: split.word };
  const verb = split.word.toLowerCase();
  if (verb === 'view') return { list: ALLOWLIST_VIEW, offset: '/allowlist view '.length, query: split.rest };
  if (verb === 'workspace' || verb === 'global') return scopedAllowlistState(verb, split.rest);
  return scopedVerbState(null, split) ?? { list: [], offset: '/allowlist '.length, query: '' };
}

function allowlistAnchor(prefix) {
  const query = argPrefix(prefix, '/allowlist', false);
  return query === null ? null : allowlistState(query).offset;
}

const SIMPLE_ARG_TABLES = Object.freeze([
  Object.freeze({ command: '/statusline', list: STATUSLINE_ARGS }),
  Object.freeze({ command: '/sound', list: SOUND_ARGS }),
  Object.freeze({ command: '/permissions', list: PERMISSIONS_ARGS }),
  Object.freeze({ command: '/add-dir', list: ADD_DIR_ARGS }),
]);

function argCompletionMatches(completion, offset, query) {
  const arg = completion.slice(offset);
  return query.length === 0 || arg.toLowerCase().startsWith(query.toLowerCase());
}

function argState(prefix) {
  const query = argPrefix(prefix, '/allowlist', false);
  if (query !== null) return allowlistState(query);
  for (const table of SIMPLE_ARG_TABLES) {
    const tableQuery = argPrefix(prefix, table.command, true);
    if (tableQuery !== null) return { list: table.list, offset: table.command.length + 1, query: tableQuery };
  }
  return null;
}

export function argCompletionAnchor(prefix) {
  for (const table of SIMPLE_ARG_TABLES) {
    if (argPrefix(prefix, table.command, true) !== null) return table.command.length + 1;
  }
  return allowlistAnchor(prefix) ?? 0;
}

export function slashCompletions(prefix) {
  const state = argState(prefix);
  if (state) {
    return state.list
      .filter((completion) => argCompletionMatches(completion, state.offset, state.query))
      .map((text) => ({ text, label: text.slice(state.offset), description: null, category: null, command: null }));
  }
  if (prefix.length === 0 || prefix[0] !== '/') return [];
  return rankedCommands(prefix).map((entry) => ({
    text: entry.text,
    label: entry.text,
    description: entry.command.description,
    category: entry.command.category,
    command: entry.command,
  }));
}

export const slashCompletionCount = (prefix) => slashCompletions(prefix).length;
export const nthSlashCompletion = (prefix, n) => slashCompletions(prefix)[n]?.text ?? null;
export const completeCommand = slashCompletions;

const ARG_COMPLETIONS_WITH_MORE = new Set([
  '/allowlist add', '/allowlist remove', '/allowlist reset', '/allowlist view', '/allowlist workspace', '/allowlist global',
  '/allowlist workspace add', '/allowlist workspace remove', '/allowlist workspace reset',
  '/allowlist global add', '/allowlist global remove', '/allowlist global reset',
  ...['', 'workspace ', 'global '].flatMap((scope) => ['add', 'remove'].flatMap((verb) => ALLOWLIST_KINDS.map((kind) => `/allowlist ${scope}${verb} ${kind}`))),
  '/add-dir add', '/add-dir remove',
]);

export function slashCompletionHasArgs(text) {
  if (ARG_COMPLETIONS_WITH_MORE.has(text)) return true;
  const command = COMMANDS.find((entry) => entry.command === text || entry.aliases.includes(text));
  return command ? command.hasArgs : false;
}

export const renderSlashHelp = () => COMMANDS.map((command) => command.help).join(' ');
export const renderSlashWelcome = () => COMMANDS.filter((command) => command.welcome).map((command) => command.command).join('  ');

function helpFields(command) {
  return [
    { text: command.command },
    ...command.aliases.map((alias) => ({ text: alias })),
    { text: command.help, kind: 'text' },
    { text: command.description, kind: 'text' },
    { text: categoryLabel(command.category), kind: 'text' },
  ];
}

export function helpCatalog({ category = null, query = '', supportedOnly = false } = {}) {
  const ordered = CATEGORIES.flatMap((name) => COMMANDS.filter((command) => command.category === name));
  const matchAt = (position) => {
    const command = ordered[position];
    if (category && command.category !== category) return null;
    if (supportedOnly && !command.supported) return null;
    return fuzzyMatch(query, helpFields(command));
  };
  return filterMatches(ordered.length, matchAt).map((position) => ordered[position]);
}

export const helpCategoryCount = (category, query = '') => helpCatalog({ category, query }).length;

export function unsupportedNotice(command) {
  return `${command.command} is not available in this terminal: ${command.unsupportedReason}`;
}

const textWidth = (text) => Array.from(text).length;

function ellipsize(text, width) {
  const flat = text.replace(/[\r\n]/g, ' ');
  const chars = Array.from(flat);
  if (width <= 0) return '';
  if (chars.length <= width) return flat;
  if (width === 1) return '…';
  return `${chars.slice(0, width - 1).join('')}…`;
}

function clipSegments(segments, width) {
  const out = [];
  let used = 0;
  for (const segment of segments) {
    const chars = Array.from(segment.text);
    const room = width - used;
    if (room <= 0) break;
    out.push(chars.length <= room ? segment : { ...segment, text: chars.slice(0, room).join('') });
    used += Math.min(chars.length, room);
  }
  return out;
}

const segmentsWidth = (segments) => segments.reduce((sum, segment) => sum + textWidth(segment.text), 0);
const seg = (text, style = null) => ({ text, style });

function categoryTab(label, active) {
  return active ? seg(`[${label}]`, 'selected') : seg(label, 'dim');
}

const tabLabel = (category) => (category ? categoryLabel(category) : 'All');

function headerRow(count, category, cols) {
  const title = seg(`Commands ${count}`, 'selected');
  const tabs = [null, ...CATEGORIES].map((name) => categoryTab(tabLabel(name), name === category));
  const wide = [title, ...tabs.flatMap((tab) => [seg('  '), tab])];
  if (segmentsWidth(wide) <= cols) return wide;
  const activeIndex = category ? CATEGORIES.indexOf(category) + 1 : 0;
  for (let prefixCount = tabs.length - 1; prefixCount > 0; prefixCount -= 1) {
    const packed = [title, ...tabs.slice(0, prefixCount).flatMap((tab) => [seg('  '), tab]), seg('  '), seg('…', 'dim')];
    if (activeIndex >= prefixCount) packed.push(seg('  '), categoryTab(tabLabel(category), true));
    if (segmentsWidth(packed) <= cols) return packed;
  }
  const compact = [title, seg('  '), categoryTab(tabLabel(category), true)];
  if (segmentsWidth(compact) <= cols) return compact;
  return clipSegments([categoryTab(tabLabel(category), true)], cols);
}

const SHORTCUT_INDENT = 4;
const SHORTCUT_KEY_COLUMN = Math.max(...KEYBOARD_SHORTCUTS.map((shortcut) => textWidth(shortcut.keys))) + 2;

function shortcutRow(shortcut, cols) {
  const keys = shortcut.keys;
  const pad = ' '.repeat(Math.max(SHORTCUT_KEY_COLUMN - textWidth(keys), 0));
  return [seg(' '.repeat(SHORTCUT_INDENT)), seg(keys + pad), seg(ellipsize(shortcut.description, cols - (SHORTCUT_INDENT + SHORTCUT_KEY_COLUMN)), 'dim')];
}

function commandRow(command, selected, cols, descriptionColumn) {
  const indent = cols <= 2 ? 0 : 2;
  const gutter = descriptionColumn >= indent + INLINE_PICKER_COLUMN_GAP ? INLINE_PICKER_COLUMN_GAP : 0;
  const style = selected ? 'selected' : 'dim';
  const name = ellipsize(command.command, Math.max(descriptionColumn - indent - gutter, 0));
  const pad = Math.max(descriptionColumn - indent - textWidth(name), 0);
  return [seg(' '.repeat(indent)), seg(name, style), seg(' '.repeat(pad)), seg(ellipsize(command.description, Math.max(cols - descriptionColumn, 0)), style)];
}

function descriptionColumn(items, cols) {
  const indent = cols <= 2 ? 0 : 2;
  const widest = Math.max(0, ...items.map((command) => textWidth(command.command)));
  return Math.min(indent + widest + INLINE_PICKER_COLUMN_GAP, cols);
}

function visibleWindow(count, selected, windowStart, itemBudget, maxItems) {
  const limit = Math.min(itemBudget, maxItems);
  let first = Math.min(windowStart, count - 1);
  if (selected < first) first = selected;
  if (selected >= first + limit) first = selected - limit + 1;
  return { first, visible: Math.max(Math.min(limit, count - first), 0) };
}

export function helpRows({ cols = 80, maxRows = Infinity, maxItems = HELP_MAX_VISIBLE_ITEMS, category = null, query = '', selected = 0, windowStart = 0, supportedOnly = false } = {}) {
  if (maxRows === 0 || cols === 0) return [];
  const items = helpCatalog({ category, query, supportedOnly });
  const showHeader = maxRows > 2;
  const rows = showHeader ? [headerRow(items.length, category, cols), []] : [];
  if (items.length === 0) {
    rows.push([seg(ellipsize('No commands found.', cols), 'dim')]);
    return rows.slice(0, maxRows);
  }
  const bodyBudget = maxRows - rows.length;
  const showShortcuts = category === null && query.length === 0 && bodyBudget > KEYBOARD_SHORTCUTS.length + 1;
  if (showShortcuts) {
    rows.push([seg('  '), seg(ellipsize('Keyboard shortcuts', cols - 2), 'dim')]);
    for (const shortcut of KEYBOARD_SHORTCUTS) rows.push(shortcutRow(shortcut, cols));
  }
  const itemBudget = bodyBudget - (showShortcuts ? KEYBOARD_SHORTCUTS.length + 1 : 0);
  const chosen = selected === null ? -1 : selected % items.length;
  const window = visibleWindow(items.length, Math.max(chosen, 0), windowStart, itemBudget, maxItems);
  const column = descriptionColumn(items, cols);
  for (let offset = 0; offset < window.visible; offset += 1) {
    const index = window.first + offset;
    rows.push(commandRow(items[index], index === chosen, cols, column));
  }
  return rows;
}

export function helpText({ cols = 80, category = null, query = '', supportedOnly = false } = {}) {
  const rows = helpRows({ cols, category, query, supportedOnly, maxItems: Infinity, selected: null });
  return rows.map((row) => row.map((segment) => segment.text).join('')).join('\n');
}

const commandEnd = (text) => {
  const index = text.search(/[ \t\n\v\f\r]/);
  return index < 0 ? text.length : index;
};

const leftTrimmed = (line) => (isBareExit(line) ? '/exit' : trimStart(line, WHITESPACE));

function describeCommand(text) {
  const end = commandEnd(text);
  const token = text.slice(0, end);
  const command = lookupCommand(token);
  return { name: command ? command.command : token, token, args: trimBoth(text.slice(end), ASCII_WHITESPACE), command };
}

export function parseCommand(line) {
  const text = leftTrimmed(line);
  return text[0] === '/' ? describeCommand(text) : null;
}

function resolveSelection(text, selectedIndex) {
  if (slashCompletionPrefix(text) === null) return text;
  const count = slashCompletionCount(text);
  if (count === 0) return text;
  return nthSlashCompletion(text, selectedIndex % count) ?? text;
}

function isUnknownSlashCommand(text, pickerDismissed) {
  if (text[0] !== '/' || pickerDismissed) return false;
  if (commandEnd(text) !== text.length || text.slice(1).includes('/')) return false;
  return slashCompletionCount(text) === 0;
}

export function resolveSubmission(line, { selectedIndex = 0, pickerDismissed = false } = {}) {
  const text = resolveSelection(leftTrimmed(line), selectedIndex);
  if (text[0] === '/') {
    const parsed = describeCommand(text);
    if (parsed.command) return { kind: 'command', ...parsed };
    if (isUnknownSlashCommand(text, pickerDismissed)) return { kind: 'unknown-command', ...parsed };
  }
  return { kind: 'prompt', text: line };
}

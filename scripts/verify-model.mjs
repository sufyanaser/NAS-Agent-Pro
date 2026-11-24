// Measures one OpenAI-compatible endpoint: tool calling, usable context, small coding tasks and speed.
// Usage: node scripts/verify-model.mjs <baseUrl> <model> [contextTokens]
// Generated code runs in a child Node process under --permission (no files, no network, no child processes).
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const { console, fetch, AbortSignal } = globalThis;

const [baseUrl = 'http://127.0.0.1:4397/v1', model = 'bonsai-2-27b', contextArg = '32768'] = process.argv.slice(2);
const contextTokens = Number(contextArg);
const only = process.env.VERIFY_ONLY?.split(',');
const results = [];
const record = (name, status, detail = '') => { results.push({ name, status, detail }); console.log(`${status.padEnd(5)} ${name}${detail ? ` — ${detail}` : ''}`); };

async function chat(body, timeoutMs = 300_000) {
  const started = Date.now();
  const reply = await fetch(`${baseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, ...body }), signal: AbortSignal.timeout(timeoutMs) });
  const text = await reply.text();
  if (!reply.ok) throw new Error(`HTTP ${reply.status}: ${text.slice(0, 200)}`);
  const data = JSON.parse(text);
  return { message: data.choices[0].message, finish: data.choices[0].finish_reason, usage: data.usage ?? {}, timings: data.timings ?? {}, ms: Date.now() - started };
}

const tools = [
  { type: 'function', function: { name: 'read_file', description: 'Read a text file from the workspace', parameters: { type: 'object', properties: { path: { type: 'string' }, startLine: { type: 'integer' }, endLine: { type: 'integer' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'edit_file', description: 'Replace one exact piece of text in a file', parameters: { type: 'object', properties: { path: { type: 'string' }, oldText: { type: 'string' }, newText: { type: 'string' } }, required: ['path', 'oldText', 'newText'] } } },
  { type: 'function', function: { name: 'run_check', description: 'Run a named verification command', parameters: { type: 'object', properties: { name: { type: 'string', enum: ['test', 'lint'] } }, required: ['name'] } } },
];
const parseArgs = (call) => { try { return JSON.parse(call.function.arguments); } catch { return null; } };

// 1. Endpoint and model listing
try {
  const listed = await (await fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(8_000) })).json();
  const ids = (listed.data ?? []).map((entry) => entry.id);
  record('endpoint lists the model', ids.includes(model) ? 'PASS' : 'FAIL', ids.join(', '));
} catch (error) { record('endpoint lists the model', 'FAIL', error.message); }

// 2. Tool calling: one call with the right arguments, then use of the tool result, then no call when none is needed
try {
  const system = { role: 'system', content: 'You are a coding agent. Use the tools to inspect and change files. Do not guess file contents.' };
  const user = { role: 'user', content: 'The function add in src/math.js returns a - b. Fix it so it returns a + b.' };
  const first = await chat({ messages: [system, user], tools, tool_choice: 'auto', max_tokens: 2000 });
  const call = first.message.tool_calls?.[0];
  const args = call ? parseArgs(call) : null;
  record('tool call: reads the file first with valid JSON arguments', call?.function.name === 'read_file' && args?.path === 'src/math.js' ? 'PASS' : 'FAIL',
    call ? `${call.function.name} ${call.function.arguments}` : `no tool call; finish=${first.finish}`);
  if (call) {
    const history = [system, user, { role: 'assistant', content: first.message.content ?? null, tool_calls: first.message.tool_calls },
      { role: 'tool', tool_call_id: call.id, content: 'export function add(a, b) {\n  return a - b;\n}\n' }];
    const second = await chat({ messages: history, tools, tool_choice: 'auto', max_tokens: 2000 });
    const edit = second.message.tool_calls?.[0]; const editArgs = edit ? parseArgs(edit) : null;
    const good = edit?.function.name === 'edit_file' && editArgs?.path === 'src/math.js' && 'export function add(a, b) {\n  return a - b;\n}\n'.includes(editArgs.oldText ?? '\u0000') && /a \+ b/.test(editArgs.newText ?? '');
    record('tool call: second turn edits with text that exists in the file', good ? 'PASS' : 'FAIL', edit ? `${edit.function.name} ${edit.function.arguments.slice(0, 160)}` : `no tool call; ${String(second.message.content).slice(0, 120)}`);
    if (edit) {
      const third = await chat({ messages: [...history, { role: 'assistant', content: second.message.content ?? null, tool_calls: second.message.tool_calls },
        { role: 'tool', tool_call_id: edit.id, content: 'edited src/math.js' }], tools, tool_choice: 'auto', max_tokens: 2000 });
      const check = third.message.tool_calls?.[0];
      // Re-reading the file to confirm the edit is as sound as running the check; what is measured is a well-formed next call.
      record('tool call: third turn continues with a valid call (run_check or read_file)', ['run_check', 'read_file'].includes(check?.function.name) && parseArgs(check) !== null ? 'PASS' : 'FAIL', check ? check.function.arguments : `no tool call; ${String(third.message.content).slice(0, 120)}`);
    }
  }
  const plain = await chat({ messages: [{ role: 'user', content: 'What is 17 * 3? Answer with the number only.' }], tools, tool_choice: 'auto', max_tokens: 1500 });
  record('tool call: none issued when no tool is needed', !plain.message.tool_calls?.length && /51/.test(plain.message.content ?? '') ? 'PASS' : 'FAIL', String(plain.message.content).trim().slice(0, 60));
} catch (error) { record('tool calling', 'FAIL', error.message); }

// 3. Context: a fact hidden in a long prompt, at about 25%, 50% and 80% of the configured window
for (const share of only ? [] : [0.25, 0.5, 0.8]) {
  try {
    const target = Math.floor(contextTokens * share);
    const code = `NAS-${Math.floor(1000 + Math.random() * 9000)}`;
    const line = (i) => `Log entry ${i}: relay heartbeat ok, queue depth ${i % 7}, last task verify_file finished in ${(i * 13) % 900} ms.\n`;
    const lines = Math.floor(target / 27); // measured: about 27 tokens per line
    let text = ''; for (let i = 0; i < lines; i += 1) text += i === Math.floor(lines / 3) ? `Log entry ${i}: maintenance code is ${code}.\n` : line(i);
    const answer = await chat({ messages: [{ role: 'user', content: `${text}\nWhat is the maintenance code in the log above? Answer with the code only.` }], max_tokens: 1500 });
    record(`context: recalls a fact from a ${answer.usage.prompt_tokens}-token prompt`, (answer.message.content ?? '').includes(code) ? 'PASS' : 'FAIL',
      `${(answer.ms / 1000).toFixed(1)} s, prompt ${Math.round(answer.timings.prompt_per_second ?? 0)} tok/s`);
  } catch (error) { record(`context at ${share * 100}% of ${contextTokens}`, 'FAIL', error.message.slice(0, 160)); }
}

// 4. Coding: small functions, checked by running them
const tasks = [
  { name: 'slugify', ask: 'slugify(text): lower-case, trim, replace every run of characters that are not a-z or 0-9 with one hyphen, no leading or trailing hyphen.', test: 'if (slugify("  Hello, World!  ") !== "hello-world" || slugify("NAS FM 98.7") !== "nas-fm-98-7" || slugify("---") !== "") throw new Error("wrong")' },
  { name: 'mergeIntervals', ask: 'mergeIntervals(list): list of [start, end] pairs; return merged overlapping or touching intervals sorted by start. Do not mutate the input.', test: 'const a=[[8,10],[1,3],[2,6],[15,18],[18,20]]; const r=mergeIntervals(a); if (JSON.stringify(r)!=="[[1,6],[8,10],[15,20]]"||a[0][0]!==8||mergeIntervals([]).length!==0) throw new Error("wrong")' },
  { name: 'parseDuration', ask: 'parseDuration(text): parse strings like "1h30m", "45s", "2h", "1h2m3s" into total seconds; throw an Error for anything else, including the empty string.', test: 'if (parseDuration("1h30m")!==5400||parseDuration("45s")!==45||parseDuration("1h2m3s")!==3723) throw new Error("wrong"); for (const bad of ["", "abc", "5", "1m1h"]) { let threw=false; try { parseDuration(bad) } catch { threw=true } if (!threw) throw new Error("accepted "+bad) }' },
  { name: 'lruCache', ask: 'createLru(capacity): returns an object with get(key) (undefined when absent) and set(key, value); when capacity is exceeded the least recently used entry is dropped; get counts as use.', test: 'const c=createLru(2); c.set("a",1); c.set("b",2); c.get("a"); c.set("c",3); if (c.get("b")!==undefined||c.get("a")!==1||c.get("c")!==3) throw new Error("wrong")' },
  { name: 'topoSort', ask: 'topoSort(graph): graph is an object mapping a node to the array of nodes it depends on; return an array where every node comes after its dependencies; throw an Error when there is a cycle. Nodes that appear only as dependencies are included.', test: 'const r=topoSort({app:["lib","util"],lib:["util"],util:[]}); if (r.length!==3||r.indexOf("util")>r.indexOf("lib")||r.indexOf("lib")>r.indexOf("app")) throw new Error("order"); if (!topoSort({a:["b"]}).includes("b")) throw new Error("missing"); let t=false; try { topoSort({a:["b"],b:["a"]}) } catch { t=true } if (!t) throw new Error("cycle")' },
  { name: 'csvLine', ask: 'parseCsvLine(line): split one CSV line into fields; fields may be wrapped in double quotes, quoted fields may contain commas, and "" inside a quoted field is one double quote.', test: 'const r=parseCsvLine(\'a,"b,c","say ""hi""",,d\'); if (JSON.stringify(r)!==JSON.stringify(["a","b,c",\'say "hi"\',"","d"])) throw new Error(JSON.stringify(r))' },
];
// VERIFY_CODING_TOKENS raises the answer budget (a reasoning model spends part of it on thinking); VERIFY_ONLY=a,b limits the tasks.
const codingTokens = Number(process.env.VERIFY_CODING_TOKENS ?? 4000);
let solved = 0; let generated = 0; let generationMs = 0;
for (const task of tasks) {
  if (only && !only.includes(task.name)) continue;
  try {
    const answer = await chat({ messages: [{ role: 'user', content: `Write a JavaScript function. ${task.ask}\nReply with one \`\`\`js code block that defines the function at top level, no exports, no explanation.` }], max_tokens: codingTokens }, 600_000);
    generated += answer.usage.completion_tokens ?? 0; generationMs += answer.timings.predicted_ms ?? answer.ms;
    const source = /```(?:js|javascript)?\s*([\s\S]*?)```/.exec(answer.message.content ?? '')?.[1];
    if (!source) { record(`coding: ${task.name}`, 'FAIL', `no code block; finish=${answer.finish}`); continue; }
    const run = spawnSync(process.execPath, ['--permission', '-e', `${source}\n;${task.test}`], { timeout: 10_000, encoding: 'utf8' });
    if (run.status === 0) solved += 1;
    record(`coding: ${task.name}`, run.status === 0 ? 'PASS' : 'FAIL', run.status === 0 ? `${(answer.ms / 1000).toFixed(1)} s` : (run.stderr || 'timeout').split('\n').find((l) => /Error/.test(l))?.slice(0, 140) ?? 'failed');
  } catch (error) { record(`coding: ${task.name}`, 'FAIL', error.message.slice(0, 160)); }
}

// 5. Speed
console.log(`\nINFO  coding ${solved} of ${tasks.length}; generation ${generationMs > 0 ? (generated / (generationMs / 1000)).toFixed(1) : 'n/a'} tokens/s over ${generated} tokens (reasoning included)`);
const failed = results.filter((r) => r.status === 'FAIL').length;
console.log(`RESULT ${results.length - failed} PASS, ${failed} FAIL`);
process.exit(failed > 0 ? 1 : 0);

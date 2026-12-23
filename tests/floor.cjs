// Optional Node test. Exercise the production routing and layout with a minimal DOM,
// no network, browser, packages, or real transcripts. Does not test pixel rendering.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const noop = () => {};
function node() {
  return {
    dataset: {}, style: {setProperty: noop}, childNodes: [],
    classList: {add: noop, remove: noop, toggle: noop},
    addEventListener: noop, setAttribute: noop, remove: noop, insertBefore: noop, replaceWith: noop,
    append(...children) { this.childNodes.push(...children); },
    appendChild(child) { this.append(child); return child; },
    querySelector: node, querySelectorAll: () => [],
    getBoundingClientRect: () => ({top: 70}),
    getContext: () => ({measureText: s => ({width: s.length * 6})}),
  };
}
const root = node();
root.clientWidth = 1400;
const ctx = vm.createContext({
  window: {}, document: {
    ...node(), body: node(), createElement: node, createElementNS: node,
    getElementById: id => id === "floor" ? root : null,
  },
  matchMedia: () => ({matches: true}), performance, Blob, URL,
  XMLSerializer: class { serializeToString() { return ""; } },
  setInterval: noop, requestAnimationFrame: noop, addEventListener: noop,
  fetch: () => new Promise(noop),
});
for (const file of ["floor.js", "app.js"]) {
  vm.runInContext(fs.readFileSync(__dirname + "/../static/" + file, "utf8"), ctx, {filename: file});
}
const floor = ctx.window.__floorDebug;
const id = "01945678-abcd-7000-8000-012345678901";
const claude = {id, provider: "claude", status: "idle", model: "claude-fable-5-2",
                title: "Claude session", bg_tasks: [{brief: "Bash", started_ts: 1}]};
const codex = {id: "codex-" + id, provider: "codex", status: "busy", title: "Codex session",
               cwd: "/tmp/Tester's repo", last_activity: {text: "exec_command"}, model: "gpt-test",
               subagents_running: 1, subagents_live: [{id: "worker", type: "reviewer",
                 model: "gpt-test", last_activity: {text: "apply_patch"}}]};
const sessions = [claude, codex];
floor.setSource(() => ({sessions}));
ctx.window.floorSetActive(true);
floor.settle();
const {units} = floor.check();
assert.equal(units.length, 3);
assert.equal(units.find(u => u.id === id).area, "runbay");
assert.equal(units.find(u => u.id === codex.id).area, "sequencer");
assert.equal(units.find(u => u.parent === codex.id).area, "bench");
assert.equal(floor.placeSession({...codex, needs_action: "input"}), "airlock");
assert.equal(floor.placeSession({...codex, status: "idle"}), "basement");
assert.equal(floor.stationFor("spawn_agent"), "dispatch");
assert.equal(floor.stationFor("Read: abc"), "microscope");
assert.equal(floor.stationFor("toString"), "planning");
assert.match(ctx.drawerHead(codex), new RegExp("codex resume " + id));
assert.doesNotMatch(ctx.drawerHead(codex), /claude --resume|data-open="app"/);
assert.match(ctx.resumeButton(claude), /claude --resume/);
root.clientWidth = 390;
ctx.window.renderFloor();
assert.match(root.childNodes[1].innerHTML, /Codex · working/);
assert.match(root.childNodes[1].innerHTML, /reviewer @ Bench/);
console.log("Passed provider actions, mixed Lab Floor routing, desktop layout and narrow list");

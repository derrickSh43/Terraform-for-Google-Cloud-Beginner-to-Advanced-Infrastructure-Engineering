/* Course app: lesson flow (learn -> lab -> challenge -> troubleshoot -> done), editor, checks. */
"use strict";

const STEP_LABEL = { learn: "Learn", lab: "Lab", challenge: "Challenge", broken: "Troubleshoot", done: "Done" };
const S = {
  course: null, lesson: null, stage: "learn", viewStage: null,
  target: "workspace",            // which folder the editor shows: workspace | broken
  files: [], open: null, models: {}, dirty: new Set(),
  expanded: new Set(),                                // folders open in the file tree
  open1: null, open2: null, pane: 0, editor2: null,   // split view: what each pane shows; open = the focused pane's file
  report: null, checking: false, editor: null, monaco: null, resultsTab: "req",
};

// ------------------------------------------------------------------ utilities
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

async function api(path, body) {
  const opts = body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  const r = await fetch(path, opts);
  const data = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  if (!r.ok || data.error) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}

let toastTimer;
function toast(msg, kind = "") {
  const t = $("#toast");
  t.textContent = msg; t.className = kind; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 3500);
}

const prog = () => S.lesson.progress || (S.lesson.progress = {});
const stepDone = (s) => ["passed", "skipped"].includes(prog()[s]);

async function saveProgress(patch) {
  const r = await api("/api/progress", { id: S.lesson.id, progress: patch });
  S.lesson.progress = r.progress;
}

function currentStage() {
  if (!S.lesson.started) return "learn";
  for (const s of S.lesson.steps) if (!stepDone(s)) return s;
  return "done";
}

// ------------------------------------------------------------------ boot
async function boot() {
  S.course = await api("/api/course");
  renderDrawer();
  const editorReady = loadEditor();          // load the editor while the lesson renders
  S.editorReady = editorReady;
  $("#btn-update").onclick = runUpdate;
  checkUpdate(false);
  const want = new URLSearchParams(location.search).get("lesson");
  await openLesson(want || S.course.current);
}

async function openLesson(id) {
  if (S.dirty.size && !confirm("You have unsaved changes. Save them first?")) { /* discard */ } else if (S.dirty.size) await saveAll();
  S.lesson = await api(`/api/lesson?id=${id}`);
  S.report = null; S.viewStage = null;
  S.stage = currentStage();
  history.replaceState(null, "", `?lesson=${S.lesson.id}`);
  $("#lesson-title").textContent = `Lesson ${S.lesson.id} · ${S.lesson.title}`;
  document.title = `${S.lesson.id} · ${S.lesson.title}`;
  $("#drawer").hidden = true;
  renderDrawer();
  render();
  renderResults();
  await switchTarget(S.stage === "broken" ? "broken" : "workspace", true);
}

// ------------------------------------------------------------------ updates
async function checkUpdate(asked) {
  const b = $("#btn-update");
  try {
    b.disabled = true;
    const u = await api("/api/update").finally(() => (b.disabled = false));
    S.update = u.supported ? u : null;
    b.hidden = !u.supported;
    b.classList.toggle("primary", u.count > 0);
    b.textContent = u.count ? `⬆ Update available (${u.count})` : "Check for updates";
    b.title = `Your version: ${u.version || "?"}. Updating keeps your work and progress.`;
    if (asked && u.error) toast(u.error, "bad");
    else if (asked && !u.count) toast("You have the latest version ✓", "ok");
  } catch (e) { if (asked) toast(e.message, "bad"); }       // at start-up, stay quiet when offline
}

async function runUpdate() {
  if (!S.update?.count) return checkUpdate(true);
  if (S.checking) { toast("A check is running. Update when it has finished."); return; }
  const list = S.update.changes.map((c) => `• ${c}`).join("\n");
  if (!confirm(`What's new:\n\n${list}\n\nUpdate and restart the app? Your work and progress are kept.`)) return;
  const b = $("#btn-update");
  try {
    if (S.dirty.size) await saveAll();
    b.disabled = true; b.textContent = "Updating…";
    const { boot } = await api("/api/update", {});
    for (let i = 0; i < 60; i++) {                          // wait for the restarted app
      await new Promise((r) => setTimeout(r, 1000));
      try { if ((await api("/api/course")).boot !== boot) { location.reload(); return; } } catch { /* restarting */ }
    }
    toast("Updated, but the app did not come back. Start it again with: python course.py", "bad");
  } catch (e) { alert(e.message); b.disabled = false; checkUpdate(false); }
}

// ------------------------------------------------------------------ ⋮ menu
function openMenu(open) {
  const m = $("#more-menu");
  m.hidden = !open;
  if (!open) return;
  const item = (k) => m.querySelector(`[data-menu="${k}"]`);
  const started = !!S.lesson?.started;
  item("start-over").disabled = !started;
  item("start-over").textContent = S.lesson ? `Start lesson ${S.lesson.id} over…` : "Start this lesson over…";
  item("restore-broken").hidden = !(S.lesson?.steps.includes("broken") && (S.target === "broken" || prog().broken));
  item("update").hidden = !S.update;
  item("save").disabled = !S.dirty.size;
}

async function menuAction(k) {
  openMenu(false);
  if (k === "lessons") $("#drawer").hidden = false;
  else if (k === "save") saveAll();
  else if (k === "start-over") startOver();
  else if (k === "restore-broken") { if (S.target !== "broken") await viewStage("broken"); resetBroken(); }
  else if (k === "update") runUpdate();
  else if (k === "clean") cleanBuilds();
  else if (k === "stop") stopApp();
}

async function startOver() {
  if (S.checking) { toast("A check is running. Try again when it has finished."); return; }
  const L = S.lesson;
  if (!confirm(`Start lesson ${L.id} over?\n\nYou get fresh starter files and the lesson's progress is cleared. ` +
               `Your current files are moved to workspace/.backups, not deleted.`)) return;
  try {
    S.dirty.clear();                                        // discard unsaved edits: the old files are being backed up
    const r = await api("/api/reset", { id: L.id, target: "workspace" });
    await openLesson(L.id);
    toast(r.backup ? `Started over. Your old files are in ${r.backup}` : "Started over.", "ok");
  } catch (e) { toast(e.message, "bad"); }
}

async function cleanBuilds() {
  if (S.checking) { toast("A check is running. Try again when it has finished."); return; }
  if (!confirm("Delete the generated build folders in .course/build?\n\nYour work, progress and the downloaded providers are kept. The next check of each lesson is a little slower.")) return;
  toast("Freeing disk space… this can take a minute.");
  try { await api("/api/clean", {}); toast("Disk space freed.", "ok"); } catch (e) { toast(e.message, "bad"); }
}

async function stopApp() {
  try {
    if (S.dirty.size) await saveAll();
    await api("/api/stop", {});
  } catch (e) { toast(e.message, "bad"); return; }
  const d = document.createElement("div");
  d.id = "stopped";
  d.innerHTML = "<div><b>✓ Saved. The course app has stopped.</b><br>Your files and progress are kept, and next time it opens where you left off.<br>" +
    "You can close this tab. To come back, run <code>python course.py</code> in the course folder.</div>";
  document.body.appendChild(d);
}

// ------------------------------------------------------------------ header + drawer
function renderStages() {
  const stages = ["learn", ...S.lesson.steps, "done"];
  const cur = S.stage, view = S.viewStage || S.stage;
  $("#stages").innerHTML = stages.map((s, i) => {
    let cls = "stage", dot = "○";
    const st = s === "learn" ? (S.lesson.started ? "passed" : "") : s === "done" ? (cur === "done" ? "passed" : "") : prog()[s];
    if (st === "passed") { cls += " done"; dot = "✓"; }
    if (st === "skipped") { cls += " skipped"; dot = "–"; }
    if (s === view) { cls += " current"; dot = s === cur && st !== "passed" ? "●" : dot; }
    const reachable = s === "learn" || st || s === cur;
    return (i ? '<span class="stage-sep">›</span>' : "") +
      `<button class="${cls}" data-stage="${s}" ${reachable ? "" : "disabled"}><span class="dot">${dot}</span>${STEP_LABEL[s]}</button>`;
  }).join("");
  $("#stages").querySelectorAll("button").forEach((b) => b.onclick = () => viewStage(b.dataset.stage));
}

async function viewStage(s) {
  S.viewStage = s === S.stage ? null : s;
  if (S.lesson.started) await switchTarget(s === "broken" ? "broken" : "workspace");
  render();
}

function renderDrawer() {
  if (!S.course) return;
  const names = { 1: "Foundations", 2: "Core infrastructure", 3: "Cloud apps & automation", 4: "Advanced & system design" };
  let html = "", phase = null;
  for (const l of S.course.lessons) {
    if (l.phase !== phase) { phase = l.phase; html += `<div class="phase-head">Phase ${phase} · ${names[phase] || ""}</div>`; }
    const mark = l.done ? "✓" : l.started ? "●" : "";
    const cls = ["lesson-item", l.status !== "ready" ? "planned" : "", S.lesson && S.lesson.id === l.id ? "active" : ""].join(" ");
    html += `<div class="${cls}" data-id="${l.id}"><span class="num">${l.id}</span><span class="mark" style="color:${l.done ? "var(--ok)" : "var(--accent)"}">${mark}</span><span>${esc(l.title)}</span></div>`;
  }
  $("#lesson-list").innerHTML = html;
  $("#lesson-list").querySelectorAll(".lesson-item:not(.planned)").forEach((el) => el.onclick = () => openLesson(el.dataset.id));
}

// ------------------------------------------------------------------ left pane
function render() {
  renderStages();
  const view = S.viewStage || S.stage;
  const c = $("#content");
  if (view === "learn") c.innerHTML = learnView();
  else if (view === "lab" || view === "challenge") c.innerHTML = taskView(view);
  else if (view === "broken") c.innerHTML = brokenView();
  else c.innerHTML = doneView();
  c.scrollTop = 0; $("#left").scrollTop = 0;
  wireContent();
  drawDiagrams(c);
}

// ------------------------------------------------------------------ diagrams
// Mermaid is cached locally by setup (or fetched once in the background by the app). Without it,
// diagrams stay as their source text.
let mermaidReady = null;
const diagramCache = new Map();          // source -> svg, so re-renders don't redraw

function loadMermaid(url) {
  if (!mermaidReady) {
    mermaidReady = new Promise((ok, fail) => {
      const s = document.createElement("script");
      s.src = url; s.onload = ok; s.onerror = fail;
      document.head.appendChild(s);
    }).then(() => {
      window.mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "dark",
        fontFamily: getComputedStyle(document.documentElement).fontFamily });
      return window.mermaid;
    }).catch((e) => { mermaidReady = null; throw e; });
  }
  return mermaidReady;
}

async function drawDiagrams(root) {
  const blocks = [...root.querySelectorAll("pre.mermaid-src")];
  if (!blocks.length || !S.lesson || !S.lesson.diagrams) return;
  let mermaid;
  try { mermaid = await loadMermaid(S.lesson.diagrams); } catch { return; }
  for (const pre of blocks) {
    const src = pre.textContent;
    let svg = diagramCache.get(src);
    if (!svg) {
      try { svg = (await mermaid.render(`dia-${diagramCache.size}-${Date.now()}`, src)).svg; }
      catch { continue; }                // a diagram that doesn't parse keeps its source
      diagramCache.set(src, svg);
    }
    if (!pre.isConnected) continue;      // the page changed while drawing
    const fig = document.createElement("figure");
    fig.className = "diagram";
    fig.innerHTML = `<div class="dia" title="Click to enlarge">${svg}</div>` +
      `<details><summary>Show the Mermaid source</summary></details>`;
    pre.replaceWith(fig);
    fig.querySelector("details").appendChild(pre);
    fig.querySelector(".dia").onclick = () => enlargeDiagram(svg);
  }
}

function enlargeDiagram(svg) {
  const o = document.createElement("div");
  o.className = "diagram-zoom";
  o.innerHTML = `<div class="bar"><span class="muted">Diagram · scroll to pan</span><button data-close>Close ✕</button></div><div class="canvas">${svg}</div>`;
  const close = () => { o.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  o.querySelector("[data-close]").onclick = close;
  o.onclick = (e) => { if (e.target === o) close(); };
  document.addEventListener("keydown", onKey);
  document.body.appendChild(o);
}

function learnView() {
  const L = S.lesson;
  let start = "";
  if (!L.started) {
    start = `<div class="card"><div class="kicker">Ready?</div>
      <p>Read the lesson below, then set up your files. They open in the editor on the right.</p>
      <div class="actions">` +
      (L.prev_started ? `<button class="primary big" data-act="start-mine">Start, continuing from my lesson ${L.prev} work</button>
                         <button data-act="start-fresh">Start from the official starter</button>`
                      : `<button class="primary big" data-act="start-fresh">Start the lab →</button>`) +
      `</div></div>`;
  } else {
    start = `<div class="card"><div class="actions"><button class="primary" data-act="goto-current">Continue: ${STEP_LABEL[S.stage]} →</button></div></div>`;
  }
  return `<div class="hero">${start}</div>${L.readme}${!L.started ? start : ""}`;
}

function taskIndex(step) {
  const n = S.lesson.tasks[step].length;
  return Math.min(prog()[`${step}_task`] || 0, n - 1);
}

function outcomesFor(ids) {
  if (!S.report) return [];
  return S.report.requirements.filter((r) => ids.includes(r.id));
}

function outcomeHtml(o) {
  return `<div class="outcome ${o.passed ? "pass" : "fail"}"><div class="head">${o.passed ? "✓" : "✗"} ${esc(o.id)} · ${esc(o.title)}</div>` +
    (o.passed ? "" : (o.message ? `<div class="msg">${esc(o.message)}</div>` : "") + (o.hint ? `<div class="hint">Hint: ${esc(o.hint)}</div>` : "")) + `</div>`;
}

// Read-only tasks (reading, reflection questions) are done once you press Continue on them.
// Progress saved before this existed has no list: count the ones before where you are.
function readSet(step) {
  const r = prog()[`${step}_read`];
  if (Array.isArray(r)) return new Set(r);
  const at = prog()[`${step}_task`] || 0;
  return new Set(S.lesson.tasks[step].map((_, k) => k).filter((k) => k < at));
}

function taskDone(step, t, k, passed) {
  if (prog()[step] === "passed") return true;
  if (t.final) return false;
  if (!t.ids.length) return readSet(step).has(k);
  return t.ids.every((id) => passed.has(id));
}

function taskView(step) {
  const tasks = S.lesson.tasks[step];
  const done = prog()[step];
  const i = taskIndex(step);
  const t = tasks[i];
  const passed = new Set(S.report ? S.report.passed_ids : []);
  const failedStages = S.report ? S.report.stages.filter((s) => s.status === "fail") : [];
  let status = "";
  if (S.report && !S.checking && (t.ids.length || t.final)) {
    if (t.final) {
      status = S.report.passed && S.report.level === (step === "challenge" ? "challenge" : "lab")
        ? `<div class="card ok"><b>✓ ${STEP_LABEL[step]} complete.</b></div>`
        : `<div class="card bad"><b>Not everything passes yet.</b>${failedStages.map(stageHtml).join("")}${S.report.requirements.filter((r) => !r.passed).map(outcomeHtml).join("")}</div>`;
    } else {
      const mine = outcomesFor(t.ids);
      const ok = mine.length && mine.every((o) => o.passed);
      status = `<div class="card ${ok ? "ok" : "bad"}">${ok ? "<b>✓ Task done.</b>" : '<div class="kicker">From your last check</div>'}${failedStages.map(stageHtml).join("")}${mine.map(outcomeHtml).join("")}` +
        (!mine.length && failedStages.length ? `<div class="note">The requirement checks run once the configuration is valid.</div>` : "") + `</div>`;
    }
  }
  const chips = t.ids.map((id) => `<span class="chip ${passed.has(id) ? "pass" : (S.report && S.report.requirements.some((r) => r.id === id) ? "fail" : "")}">${id}</span>`).join("");
  const info = !t.ids.length && !t.final;
  const doneTask = t.final ? false : (t.ids.length && t.ids.every((id) => passed.has(id)));
  const finalOk = t.final && S.report && S.report.passed && S.report.level === (step === "challenge" ? "challenge" : "lab");
  let actions;
  if (done && t.final) actions = `<button class="primary" data-act="goto-current">Continue: ${STEP_LABEL[S.stage]} →</button>`;
  else if (finalOk) actions = `<button class="primary big" data-act="step-complete">${step === "lab" ? "On to the next part →" : "Continue →"}</button>`;
  else if (info) actions = `<button class="primary" data-act="read-next">Continue →</button>`;
  else if (doneTask) actions = `<button class="primary big" data-act="next-task">Next task →</button>`;
  else actions = `<button class="primary big" data-act="check">${S.checking ? '<span class="spinner"></span>Checking…' : "▶ Check this task"}</button>`;
  actions += i > 0 ? `<button class="ghost" data-act="prev-task">◀ Back</button>` : "";
  if (!t.final && !doneTask && !info) actions += `<button class="ghost" data-act="skip-task">Skip task</button>`;
  if (t.final && !finalOk && !done) actions += `<button class="ghost" data-act="skip-step">Skip the ${STEP_LABEL[step].toLowerCase()}</button>`;

  const list = tasks.map((x, k) => {
    const ok = taskDone(step, x, k, passed);
    return `<li class="${k === i ? "current" : ""} ${ok ? "passed" : ""}" data-task="${k}">${ok ? "✓" : k === i ? "●" : "○"} ${esc(x.title)}</li>`;
  }).join("");
  const shellNote = /terraform (init|plan|validate)|course\.py/.test(t.html)
    ? `<div class="note">In this app, <b>▶ Check</b> runs <code>terraform init</code>, <code>validate</code> and an offline <code>plan</code> for you. Results appear under the editor.</div>` : "";
  return `<div class="kicker">${STEP_LABEL[step]} · task ${i + 1} of ${tasks.length}</div>
    <div class="task-title">${esc(t.title)}</div><div class="chips">${chips}</div>
    ${t.final ? `<p>${esc(step === "lab" ? "Everything in the lab must pass, including the guard rails that protect what is already deployed." : "Lab and challenge requirements together, one last time.")}</p>` : t.html}
    ${shellNote}<div id="task-status">${status}<div class="actions">${actions}</div></div>
    <div class="card"><div class="kicker">All tasks</div><ul class="tasklist">${list}</ul></div>`;
}

function stageHtml(s) {
  return `<div class="outcome fail"><div class="head">✗ ${esc(s.name)}: ${esc(s.summary)}</div>${s.detail ? `<div class="msg">${esc(s.detail.split("\n").slice(0, 30).join("\n"))}</div>` : ""}</div>`;
}

function brokenView() {
  const done = prog().broken;
  const ok = S.report && S.report.passed && S.target === "broken";
  return `<div class="kicker">Troubleshooting</div><div class="task-title">Something is broken. Find out what, and fix it.</div>
    ${S.lesson.broken}
    <div class="note">The broken configuration is open in the editor (<code>workspace/${S.lesson.id}-broken</code>). Press ▶ Check to see how it fails.</div>
    ${S.report && S.target === "broken" && !S.checking ? `<div id="task-status" class="card ${ok ? "ok" : "bad"}">${ok ? "<b>✓ Fixed!</b> Compare your reasoning with the answer." : "<b>Still failing.</b>"}${S.report.stages.filter((s) => s.status === "fail").map(stageHtml).join("")}${S.report.requirements.filter((r) => !r.passed).map(outcomeHtml).join("")}</div>` : ""}
    <div class="actions">${ok || done ? `<button class="primary big" data-act="broken-done">Finish the lesson →</button>` :
      `<button class="primary big" data-act="check">${S.checking ? '<span class="spinner"></span>Checking…' : "▶ Check my fix"}</button>`}
      <button class="ghost" data-act="answer">Show the answer</button>
      ${ok || done ? "" : `<button class="ghost" data-act="skip-step">Skip troubleshooting</button>`}
      <button class="ghost" data-act="reset-broken">Restore the broken files</button></div>
    <div id="answer"></div>`;
}

function doneView() {
  const L = S.lesson;
  const idx = S.course.lessons.findIndex((l) => l.id === L.id);
  const next = S.course.lessons.slice(idx + 1).find((l) => l.status === "ready");
  const line = (s) => `<li>${STEP_LABEL[s]}: ${prog()[s] === "passed" ? "✓ passed" : "skipped"}</li>`;
  return `<div class="card ok"><div class="kicker">Lesson ${L.id} complete</div><div class="task-title">${esc(L.title)}</div>
    <ul>${L.steps.map(line).join("")}</ul><h3>You can now</h3>${L.objectives}
    <div class="actions">${next ? `<button class="primary big" data-act="next-lesson" data-id="${next.id}">Next lesson: ${next.id} · ${esc(next.title)} →</button>` : "<b>That was the last lesson. Congratulations!</b>"}
    <button class="ghost" data-act="view-learn">Re-read the lesson</button></div></div>`;
}

function wireContent() {
  const on = (act, fn) => document.querySelectorAll(`[data-act="${act}"]`).forEach((b) => b.onclick = fn);
  on("start-fresh", () => startLesson(false));
  on("start-mine", () => startLesson(true));
  on("goto-current", () => viewStage(S.stage));
  on("view-learn", () => viewStage("learn"));
  on("check", runCheck);
  on("next-task", () => moveTask(+1, true));
  on("read-next", markReadAndNext);
  on("prev-task", () => moveTask(-1));
  on("skip-task", () => moveTask(+1));
  on("skip-step", skipStep);
  on("step-complete", completeStep);
  on("answer", showAnswer);
  on("broken-done", completeBroken);
  on("reset-broken", resetBroken);
  on("next-lesson", (e) => openLesson(e.currentTarget.dataset.id));
  document.querySelectorAll(".tasklist li").forEach((li) => li.onclick = async () => {
    const step = S.viewStage || S.stage;
    await saveProgress({ [`${step}_task`]: +li.dataset.task }); render();
  });
  document.querySelectorAll("#content a[data-md-link]").forEach((a) => {
    const href = a.getAttribute("href");
    if (/^https?:/.test(href)) { a.target = "_blank"; a.rel = "noopener"; }
    else a.onclick = (e) => { e.preventDefault(); followLessonLink(href); };
  });
}

// Links between a lesson's own files open that part of the app; anything else is a file to look at.
async function followLessonLink(href) {
  const [file, hash] = href.split("#");
  const steps = S.lesson.steps;
  const stage = { "README.md": "learn", "lab.md": "lab", "challenge.md": "challenge", "broken/": "broken" }[file];
  if (stage && (stage === "learn" || steps.includes(stage))) {
    await viewStage(stage);
    const h = hash && document.querySelector(`#content [data-anchor="${CSS.escape(decodeURIComponent(hash))}"]`);
    if (h) {
      h.scrollIntoView({ block: "start" });
      setTimeout(() => h.isConnected && h.scrollIntoView({ block: "start" }), 600);   // diagrams above may have drawn
    }
    return;
  }
  if (file === "ANSWER.md" || file === "broken/ANSWER.md") return toast("The answer is under “Show the answer” on the Troubleshoot step.");
  toast(`See ${href} in the lesson folder (lessons/${S.lesson.dirname}).`);
}

// ------------------------------------------------------------------ flow actions
async function startLesson(fromMine) {
  try {
    await api("/api/start", { id: S.lesson.id, from_mine: fromMine });
    S.lesson = await api(`/api/lesson?id=${S.lesson.id}`);
    S.stage = currentStage(); S.viewStage = null;
    S.course = await api("/api/course"); renderDrawer();
    await switchTarget("workspace", true);
    render(); toast("Your files are ready in the editor.", "ok");
  } catch (e) { toast(e.message, "bad"); }
}

async function moveTask(delta, autoSkipPassing = false) {
  const step = S.viewStage || S.stage;
  const tasks = S.lesson.tasks[step];
  let i = taskIndex(step) + delta;
  if (autoSkipPassing && S.report) {
    const passed = new Set(S.report.passed_ids);
    while (i < tasks.length - 1 && tasks[i].ids.length && tasks[i].ids.every((id) => passed.has(id))) i++;
  }
  i = Math.max(0, Math.min(i, tasks.length - 1));
  await saveProgress({ [`${step}_task`]: i });
  render();
}

async function markReadAndNext() {
  const step = S.viewStage || S.stage;
  const key = `${step}_read`;
  if (!Array.isArray(prog()[key])) {
    // First mark under the new scheme: keep the read-only tasks the old rule already counted.
    for (const k of readSet(step)) await saveProgress({ [key]: k });
  }
  await saveProgress({ [key]: taskIndex(step) });
  await moveTask(+1, true);
}

async function skipStep() {
  const step = S.viewStage || S.stage;
  if (!confirm(`Skip the ${STEP_LABEL[step].toLowerCase()}? You can come back to it from the bar at the top.`)) return;
  await saveProgress({ [step]: "skipped" });
  await advanceStage();
}

async function completeStep() {
  const step = S.viewStage || S.stage;
  await saveProgress({ [step]: "passed" });
  await advanceStage();
}

async function advanceStage() {
  S.stage = currentStage(); S.viewStage = null; S.report = null;
  if (S.stage === "broken") await api("/api/start", { id: S.lesson.id, target: "broken" });
  await switchTarget(S.stage === "broken" ? "broken" : "workspace", true);
  S.course = await api("/api/course"); renderDrawer();
  render(); renderResults();
}

async function completeBroken() { await saveProgress({ broken: "passed" }); await advanceStage(); }

async function resetBroken() {
  if (!confirm("Restore the original broken files? Your edits to the broken copy are lost.")) return;
  await api("/api/reset", { id: S.lesson.id, target: "broken" });
  for (const k of Object.keys(S.models)) S.models[k].dispose?.();
  S.models = {}; S.dirty.clear();
  await switchTarget("broken", true); toast("Broken files restored.");
}

async function showAnswer() {
  const r = await api(`/api/answer?id=${S.lesson.id}`);
  $("#answer").innerHTML = `<div class="card"><div class="kicker">Answer</div>${r.html}</div>`;
  $("#answer").scrollIntoView({ behavior: "smooth" });
}

// ------------------------------------------------------------------ checks
async function runCheck() {
  if (S.checking) return;
  if (!S.lesson.started) { toast("Start the lesson first."); return; }
  const view = S.viewStage || S.stage;
  await saveAll();
  S.checking = true; render(); renderResults();
  $("#btn-check").disabled = true;
  try {
    const challenge = view === "challenge" || (view === "done" && S.lesson.steps.includes("challenge"));
    S.report = await api("/api/check", { id: S.lesson.id, target: S.target, challenge });
    markErrors();
    const step = view;
    if (S.target === "broken" && S.report.passed) { await saveProgress({ broken: "passed" }); }
    if ((step === "lab" || step === "challenge") && S.lesson.tasks[step]) {
      const t = S.lesson.tasks[step][taskIndex(step)];
      if (t.final && S.report.passed) await saveProgress({ [step]: "passed" });
    }
    const n = S.report.requirements.length, ok = S.report.requirements.filter((r) => r.passed).length;
    toast(S.report.passed ? "All checks pass ✓" : n ? `${ok}/${n} requirements met` : "A Terraform stage failed - see the details", S.report.passed ? "ok" : "bad");
  } catch (e) { toast(e.message, "bad"); }
  S.checking = false; $("#btn-check").disabled = false;
  render(); renderResults();
  const st = $("#task-status") || $("#content .card.ok, #content .card.bad");
  if (st) st.scrollIntoView({ behavior: "smooth", block: "start" });
}

function markErrors() {
  if (!S.monaco || !S.report) return;
  const byFile = {};
  for (const st of S.report.stages) {
    for (const m of (st.detail || "").matchAll(/\[(error|warning)\]\s+([^\s:]+):(\d+)\s+(.*)/g)) {
      const match = S.files.filter((f) => f === m[2] || f.endsWith("/" + m[2]));
      if (match.length !== 1) continue;
      (byFile[match[0]] ||= []).push({ severity: m[1] === "error" ? S.monaco.MarkerSeverity.Error : S.monaco.MarkerSeverity.Warning,
        startLineNumber: +m[3], endLineNumber: +m[3], startColumn: 1, endColumn: 200, message: m[4] });
    }
  }
  for (const [f, model] of Object.entries(S.models)) if (model.uri) S.monaco.editor.setModelMarkers(model, "course", byFile[f] || []);
}

function renderResults() {
  const body = $("#results-body"), r = S.report;
  document.querySelectorAll("#results-tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === S.resultsTab));
  if (S.checking) { body.innerHTML = `<div class="pad"><span class="spinner"></span>Running terraform fmt, init, validate and an offline plan, then the requirement checks… (this can take a minute)</div>`; $("#results-summary").textContent = ""; return; }
  if (!r) { body.innerHTML = `<div class="muted pad">Press ▶ Check to run terraform fmt, init, validate and an offline plan, then the lesson's requirement checks.</div>`; $("#results-summary").textContent = ""; return; }
  const n = r.requirements.length, ok = r.requirements.filter((x) => x.passed).length;
  $("#results-summary").innerHTML = r.passed ? `<span style="color:var(--ok)">✓ all checks pass</span>` : `${ok}/${n} requirements · ${r.stages.filter((s) => s.status === "fail").length} failed stage(s)`;
  if (S.resultsTab === "req") {
    body.innerHTML = n ? `<div class="pad">${r.requirements.map(outcomeHtml).join("")}</div>` : `<div class="pad muted">Requirement checks didn't run - a Terraform stage failed. See Pipeline.</div>`;
  } else if (S.resultsTab === "pipeline") {
    body.innerHTML = r.stages.map((s) => `<div class="stage-row"><span class="st ${s.status}">${s.status.toUpperCase()}</span><span>${esc(s.name)}</span><span class="muted">${esc(s.summary)}</span></div>` +
      (s.status === "fail" && s.detail ? `<div class="detail">${esc(s.detail)}</div>` : "")).join("");
  } else if (S.resultsTab === "plan") {
    const plans = r.stages.filter((s) => s.name.startsWith("plan"));
    body.innerHTML = plans.length ? plans.map((s) => `<pre class="out"><b>${esc(s.name)}</b>\n${esc(s.detail || s.summary)}</pre>`).join("") : `<div class="pad muted">No plan yet - an earlier stage failed.</div>`;
  } else {
    const tests = r.stages.filter((s) => s.name.startsWith("tests"));
    body.innerHTML = tests.length ? tests.map((s) => `<div class="stage-row"><span class="st ${s.status}">${s.status.toUpperCase()}</span><span>${esc(s.name)}</span><span class="muted">${esc(s.summary)}</span></div>` + (s.detail ? `<div class="detail">${esc(s.detail)}</div>` : "")).join("") : `<div class="pad muted">This lesson has no terraform tests (or they didn't run).</div>`;
  }
}

// ------------------------------------------------------------------ editor
function langFor(path) {
  if (/\.(tf|tfvars|hcl|tftpl)$/.test(path)) return "hcl";
  if (/\.ya?ml$/.test(path)) return "yaml";
  if (/\.md$/.test(path)) return "markdown";
  if (/\.sh$/.test(path)) return "shell";
  if (/\.json$/.test(path)) return "json";
  if (/\.ps1$/.test(path)) return "powershell";
  return "plaintext";
}

function loadEditor() {
  return new Promise((resolve) => {
    const src = S.course.editor;
    const fallback = () => { if (!S.editor) { S.editor = plainEditor(); $("#editor-source").textContent = "editor: plain (run `python course.py setup` for the VS Code editor)"; } resolve(); };
    if (!src.vs) { fallback(); return; }                     // no verified local copy: plain editor
    const timer = setTimeout(fallback, 8000);
    const s = document.createElement("script");
    s.src = `${src.vs}/loader.js`;
    s.onerror = () => { clearTimeout(timer); fallback(); };
    s.onload = () => {
      window.require.config({ paths: { vs: src.vs } });
      window.require(["vs/editor/editor.main"], () => {
        clearTimeout(timer);
        S.monaco = window.monaco;
        S.editor = createMonaco($("#editor"), 0);
        $("#btn-split").hidden = false;                        // split view needs Monaco
        $("#editor-source").textContent = "editor: Monaco (VS Code)";
        resolve();
      }, fallback);
    };
    document.head.appendChild(s);
  });
}

function createMonaco(el, pane) {
  const ed = S.monaco.editor.create(el, {
    theme: "vs-dark", automaticLayout: true, fontSize: 13, minimap: { enabled: false },
    tabSize: 2, insertSpaces: true, scrollBeyondLastLine: false, renderWhitespace: "selection", model: null,
  });
  ed.addCommand(S.monaco.KeyMod.CtrlCmd | S.monaco.KeyCode.KeyS, () => saveCurrent());
  ed.addCommand(S.monaco.KeyMod.CtrlCmd | S.monaco.KeyCode.Enter, () => runCheck());
  ed.onDidFocusEditorText(() => focusPane(pane));
  return ed;
}

// Which pane file clicks go to: the one you last typed or clicked in.
function focusPane(i, force = false) {
  if (S.pane === i && !force) return;
  S.pane = S.editor2 ? i : 0;
  S.open = S.pane ? S.open2 : S.open1;
  $("#editor").classList.toggle("focused", S.pane === 0);
  $("#editor2").classList.toggle("focused", S.pane === 1);
  renderFiles();
}

// In split view each pane shows which file it holds.
function paneNames() {
  for (const [box, f] of [["#editor", S.open1], ["#editor2", S.open2]]) {
    const el = $(box);
    let tag = el.querySelector(":scope > .pane-name");
    if (!tag) { tag = document.createElement("div"); tag.className = "pane-name"; el.appendChild(tag); }
    tag.textContent = f || "";
    tag.style.visibility = f ? "" : "hidden";
  }
}

// Two files side by side (e.g. legacy code on the left, the module you're writing on the right).
// Both panes share the same models, so a file open in both stays in sync.
function toggleSplit() {
  if (!S.monaco) return;
  const box = $("#editor2");
  if (S.editor2) {
    S.editor2.dispose(); S.editor2 = null; S.open2 = null; box.hidden = true;
    focusPane(0, true);
  } else {
    box.hidden = false;
    S.editor2 = createMonaco(box, 1);
    const other = Object.keys(S.models).reverse().find((f) => f !== S.open1);
    focusPane(1, true);
    if (other || S.open1) openFile(other || S.open1);
  }
  $("#editor-wrap").classList.toggle("split", !!S.editor2);
  $("#btn-split").classList.toggle("on", !!S.editor2);
}

async function closeTab(path) {
  if (S.dirty.has(path)) await saveAll();
  const model = S.models[path];
  if (!model) return;
  delete S.models[path];
  const rest = Object.keys(S.models), next = rest[rest.length - 1] || null;
  if (S.open2 === path) { S.open2 = next; S.editor2?.setModel(next ? S.models[next] : null); }
  if (S.open1 === path) {
    S.open1 = next;
    if (S.monaco) S.editor.setModel(next ? S.models[next] : null);
    else if (next) S.editor.plain.value = S.models[next].text;
    if (!next) showEmpty(true);
  }
  model.dispose?.();
  focusPane(S.pane, true);
}

// Tab names: just the file name, unless two open files share it (main.tf in every module).
function tabLabels(paths) {
  const labels = {};
  for (const f of paths) {
    const parts = f.split("/");
    let n = 1;
    const name = () => parts.slice(-n).join("/");
    while (n < parts.length && paths.some((g) => g !== f && g.split("/").slice(-n).join("/") === name())) n++;
    labels[f] = name();
  }
  return labels;
}

function plainEditor() {
  const ta = document.createElement("textarea");
  ta.className = "plain"; ta.spellcheck = false; ta.disabled = true;
  $("#editor").appendChild(ta);
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Tab") { e.preventDefault(); const p = ta.selectionStart; ta.setRangeText("  ", p, ta.selectionEnd, "end"); ta.dispatchEvent(new Event("input")); }
  });
  ta.addEventListener("input", () => { if (S.open) { S.models[S.open].text = ta.value; markDirty(S.open); } });
  return { plain: ta };
}

async function switchTarget(target, force = false) {
  await S.editorReady;
  if (S.target === target && !force && S.files.length) return;
  if (S.dirty.size) await saveAll();
  if (S.editor2) toggleSplit();
  for (const m of Object.values(S.models)) m.dispose?.();
  S.models = {}; S.dirty.clear(); S.open = S.open1 = S.open2 = null; S.pane = 0; S.target = target;
  $("#files-label").textContent = target === "broken" ? `workspace/${S.lesson.id}-broken` : "Your files";
  if (!S.lesson.started && target === "workspace") { S.files = []; renderFiles(); showEmpty(true); return; }
  S.files = (await api(`/api/files?id=${S.lesson.id}&target=${target}`)).files;
  loadExpanded();
  renderFiles();
  setSaveState("saved");
  if (S.files.length) await openFile(S.files.find((f) => f === "main.tf") || S.files[0]); else showEmpty(true);
}

function showEmpty(on) {
  $("#editor-empty").hidden = !on;
  if (S.editor?.plain) S.editor.plain.hidden = on;
  if (S.editor && !S.editor.plain) $("#editor").querySelector(".monaco-editor") && ($("#editor").querySelector(".monaco-editor").style.visibility = on ? "hidden" : "visible");
}

// The file list is a tree: folders first, collapsible. Which folders are open is remembered per lesson.
function treeKey() { return `course-tree:${S.lesson.id}:${S.target}`; }

function loadExpanded() {
  try { S.expanded = new Set(JSON.parse(localStorage.getItem(treeKey()) || "null") || []); }
  catch { S.expanded = new Set(); }
}

function saveExpanded() {
  try { localStorage.setItem(treeKey(), JSON.stringify([...S.expanded])); } catch { /* private mode: just don't remember */ }
}

function expandTo(path) {                        // open every folder above a file
  const parts = path.split("/");
  let changed = false;
  for (let i = 1; i < parts.length; i++) {
    const d = parts.slice(0, i).join("/") + "/";
    if (!S.expanded.has(d)) { S.expanded.add(d); changed = true; }
  }
  if (changed) saveExpanded();
}

function fileTree(paths) {
  const root = { dirs: {}, files: [] };
  for (const p of paths) {
    let node = root;
    for (const d of p.split("/").slice(0, -1)) node = node.dirs[d] ||= { dirs: {}, files: [] };
    node.files.push(p);
  }
  return root;
}

function treeHtml(node, prefix = "", depth = 0) {
  let html = "";
  for (const name of Object.keys(node.dirs).sort()) {
    const dir = prefix + name + "/", open = S.expanded.has(dir);
    const dirty = [...S.dirty].some((f) => f.startsWith(dir));
    html += `<div class="dir-row ${dirty && !open ? "dirty" : ""}" data-d="${esc(dir)}" title="${esc(dir)}" style="padding-left:${8 + depth * 12}px">`
      + `<span class="chev">${open ? "▾" : "▸"}</span><span class="name">${esc(name)}</span>`
      + `<button class="icon small add" data-add="${esc(dir)}" title="New file in ${esc(dir)}">＋</button></div>`;
    if (open) html += treeHtml(node.dirs[name], dir, depth + 1);
  }
  for (const f of node.files) {
    html += `<div class="file ${f === S.open ? "active" : ""} ${S.dirty.has(f) ? "dirty" : ""}" data-f="${esc(f)}" title="${esc(f)}" style="padding-left:${22 + depth * 12}px">${esc(f.split("/").pop())}</div>`;
  }
  return html;
}

function renderFiles() {
  $("#file-list").innerHTML = treeHtml(fileTree(S.files));
  $("#file-list").querySelectorAll(".file").forEach((el) => el.onclick = () => openFile(el.dataset.f));
  $("#file-list").querySelectorAll(".dir-row").forEach((el) => el.onclick = (e) => {
    if (e.target.closest(".add")) return newFile(el.dataset.d);
    const d = el.dataset.d;
    S.expanded.has(d) ? S.expanded.delete(d) : S.expanded.add(d);
    saveExpanded(); renderFiles();
  });
  const tabs = Object.keys(S.models), labels = tabLabels(tabs);
  const elsewhere = S.editor2 ? (S.pane ? S.open1 : S.open2) : null;     // the other pane's file
  $("#tabs").innerHTML = tabs.map((f) => `<button class="tab ${f === S.open ? "active" : ""} ${f === elsewhere && f !== S.open ? "other" : ""} ${S.dirty.has(f) ? "dirty" : ""}" data-f="${esc(f)}" title="${esc(f)}">${esc(labels[f])}<span class="x" title="Close">×</span></button>`).join("");
  paneNames();
  $("#tabs").querySelectorAll(".tab").forEach((el) => el.onclick = (e) => e.target.closest(".x") ? closeTab(el.dataset.f) : openFile(el.dataset.f));
}

async function openFile(path) {
  expandTo(path);
  if (!S.models[path]) {
    const r = await api(`/api/file?id=${S.lesson.id}&target=${S.target}&path=${encodeURIComponent(path)}`);
    if (S.monaco) {
      const uri = S.monaco.Uri.parse(`file:///${S.target}/${path}`);
      S.monaco.editor.getModel(uri)?.dispose();
      const model = S.monaco.editor.createModel(r.text, langFor(path), uri);
      model.onDidChangeContent(() => markDirty(path));
      S.models[path] = model;
    } else {
      S.models[path] = { text: r.text };
    }
  }
  S.open = path;
  if (S.pane === 1 && S.editor2) {
    S.open2 = path; S.editor2.setModel(S.models[path]);
  } else {
    S.open1 = path;
    showEmpty(false);
    if (S.monaco) S.editor.setModel(S.models[path]);
    else { S.editor.plain.disabled = false; S.editor.plain.value = S.models[path].text; }
  }
  markErrors();
  renderFiles();
}

// Files save themselves shortly after you stop typing; the label next to Save says where things stand.
const AUTOSAVE_MS = 1200;
let autosaveTimer;

function setSaveState(state) {
  const el = $("#save-state");
  if (!el) return;
  el.textContent = { saving: "Saving…", saved: "✓ All changes saved", unsaved: "Unsaved changes", error: "⚠ Not saved" }[state] || "";
  el.className = `save-state ${state}`;
}

function markDirty(path) {
  if (!S.dirty.has(path)) { S.dirty.add(path); renderFiles(); }
  setSaveState("unsaved");
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => saveAll().catch(() => {}), AUTOSAVE_MS);
}

async function saveFile(path) {
  const m = S.models[path];
  if (!m) { S.dirty.delete(path); return; }
  const text = S.monaco ? m.getValue() : m.text;
  await api("/api/file", { id: S.lesson.id, target: S.target, path, text });
  if ((S.monaco ? m.getValue() : m.text) === text) S.dirty.delete(path);     // typed while saving: stays dirty
}

let saving = Promise.resolve();
function saveAll() {                                       // one save at a time, in order
  clearTimeout(autosaveTimer);
  saving = saving.catch(() => {}).then(async () => {
    if (!S.dirty.size) { if (S.lesson?.started) setSaveState("saved"); return; }
    setSaveState("saving");
    try {
      for (const p of [...S.dirty]) await saveFile(p);
      setSaveState(S.dirty.size ? "unsaved" : "saved");
    } catch (e) { setSaveState("error"); toast(`Couldn't save: ${e.message}`, "bad"); throw e; }
    finally { renderFiles(); }
  });
  return saving;
}

async function saveCurrent() { await saveAll(); }

async function formatFiles() {
  await saveAll();
  const r = await api("/api/fmt", { id: S.lesson.id, target: S.target });
  if (!r.ok) { toast("terraform fmt found a syntax error - see the message in Pipeline after ▶ Check", "bad"); return; }
  for (const f of r.changed) {
    if (!S.models[f]) continue;
    const t = (await api(`/api/file?id=${S.lesson.id}&target=${S.target}&path=${encodeURIComponent(f)}`)).text;
    if (S.monaco) { S.models[f].setValue(t); S.dirty.delete(f); } else { S.models[f].text = t; if (f === S.open1) S.editor.plain.value = t; }
  }
  renderFiles();
  toast(r.changed.length ? `Formatted ${r.changed.join(", ")}` : "Already formatted ✓", "ok");
}

// folder = "modules/network/" when started from a folder's ＋, so only the file name is typed.
async function newFile(folder = "") {
  if (!S.lesson.started) return;
  const name = prompt(folder
    ? `New file in ${folder}\nFile name, e.g. outputs.tf`
    : "New file (path inside your folder), e.g. outputs.tf or modules/web/main.tf");
  if (!name?.trim()) return;
  const path = folder + name.trim().replace(/^\/+/, "");
  if (/\.txt$/i.test(path) && !confirm(`"${path}" ends in .txt, so Terraform will ignore it. Create it anyway?`)) return;
  if (S.files.includes(path)) { await openFile(path); return; }
  try {
    await api("/api/file", { id: S.lesson.id, target: S.target, path, text: "" });
    S.files = (await api(`/api/files?id=${S.lesson.id}&target=${S.target}`)).files;
    await openFile(path);
  } catch (e) { toast(e.message, "bad"); }
}

// ------------------------------------------------------------------ wiring
function wire() {
  $("#menu-btn").onclick = () => ($("#drawer").hidden = !$("#drawer").hidden);
  $("#btn-quit").onclick = () => stopApp();
  $("#more-btn").onclick = (e) => { e.stopPropagation(); openMenu($("#more-menu").hidden); };
  $("#more-menu").querySelectorAll("button").forEach((b) => b.onclick = () => menuAction(b.dataset.menu));
  document.addEventListener("click", (e) => { if (!$("#more").contains(e.target)) openMenu(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") openMenu(false); });
  $("#drawer-close").onclick = () => ($("#drawer").hidden = true);
  $("#btn-save").onclick = () => saveCurrent();
  $("#btn-fmt").onclick = () => formatFiles();
  $("#btn-check").onclick = () => runCheck();
  $("#btn-new").onclick = () => newFile();
  $("#btn-split").onclick = () => toggleSplit();
  document.querySelectorAll("#results-tabs button").forEach((b) => b.onclick = () => { S.resultsTab = b.dataset.tab; renderResults(); });
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); saveCurrent(); }
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); runCheck(); }
  });
  window.addEventListener("beforeunload", (e) => { if (S.dirty.size) { e.preventDefault(); e.returnValue = ""; } });
  // resizable split
  const div = $("#divider"), left = $("#left");
  div.onmousedown = (e) => {
    e.preventDefault();
    const move = (ev) => { left.style.width = Math.max(300, Math.min(ev.clientX, window.innerWidth - 420)) + "px"; };
    const up = () => { document.removeEventListener("mousemove", move); document.removeEventListener("mouseup", up); };
    document.addEventListener("mousemove", move); document.addEventListener("mouseup", up);
  };
}

wire();
boot().catch((e) => { $("#content").innerHTML = `<div class="card bad">Couldn't load the course: ${esc(e.message)}</div>`; });

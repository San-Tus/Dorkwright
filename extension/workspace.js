import { formatList } from "./lists.js";
import { canDownload, suggestedFolder, validateFolder } from "./folders.js";
import { showProgress } from "./progress.js";

const el = id => document.getElementById(id);
const view = await chrome.tabs.getCurrent();
const excluded = new Set();
let state;
let busy = false;
let customFolder = sessionStorage.getItem("downloadFolder");
const supportsQuiet = typeof chrome.downloads.setUiOptions === "function";
el("quiet-option").hidden = !supportsQuiet;
el("quiet").checked = supportsQuiet && sessionStorage.getItem("quiet") !== "off";

function selection() {
  const links = state?.links || [];
  const selected = links.filter(link => !excluded.has(link.url));
  const available = selected.filter(canDownload);
  el("folder").value = customFolder ?? suggestedFolder(state?.query, selected[0]?.url);
  el("all").checked = links.length > 0 && selected.length === links.length;
  el("all").indeterminate = selected.length > 0 && selected.length < links.length;
  const reviewing = !busy && state?.phase !== "running";
  const allSelected = selected.length === links.length;
  el("all").disabled = !reviewing || !links.length;
  el("download").textContent = state?.batch?.running ? "Downloading…" :
    `${allSelected ? "Download all" : "Download selected"} (${available.length})`;
  el("export").textContent = allSelected ? "Export all as .txt" : "Export selected as .txt";
  el("download").disabled = !reviewing || state?.batch?.running || !available.length;
  el("export").disabled = !reviewing || !selected.length;
  return selected;
}

function render(next) {
  // A restored workspace can import files before it has a search tab.
  state = next || { sourceId: null, links: [] };
  el("setup").hidden = !state?.sourceId || Boolean(state.search);
  el("import").disabled = busy;
  el("start").disabled = busy;
  el("clear").disabled = busy || state?.batch?.running;
  el("folder").disabled = busy || state?.batch?.running;
  el("quiet").disabled = busy || state?.batch?.running;
  showProgress(state);
  el("pause").disabled = busy;
  el("resume").disabled = busy;
  el("notice").textContent = state?.notice || "";
  el("review").hidden = !state?.links.length;
  el("results").replaceChildren();
  if (!state?.links.length) {
    excluded.clear();
    return;
  }
  const collecting = state.phase === "running";
  el("query").textContent = state.query || "Imported links";
  el("progress").textContent = [
    `${state.links.length} unique links`,
    state.search && `${state.offsets.length} of ${state.limit} search pages`,
    collecting && "Collecting the next page…"
  ].filter(Boolean).join(" · ");
  el("source").hidden = !state.sourceId || !state.search;
  el("pause").hidden = !collecting;
  el("resume").hidden = !state.sourceId || !state.search || collecting || state.phase === "done" || state.offsets.length >= state.limit;
  const rows = document.createDocumentFragment();
  for (const link of state.links) {
    const label = document.createElement("label");
    label.className = "result";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = !excluded.has(link.url);
    box.disabled = busy || collecting;
    box.addEventListener("change", () => {
      if (box.checked) excluded.delete(link.url);
      else excluded.add(link.url);
      selection();
    });
    const title = document.createElement("span");
    title.textContent = link.title || link.url;
    const detail = document.createElement("small");
    detail.textContent = [
      link.error || ({ waiting: "Waiting", active: "Downloading", complete: "Saved" }[link.transfer]) ||
        (link.downloadId !== undefined && "Queued in Chrome"),
      link.title && link.url
    ].filter(Boolean).join(" · ");
    if (detail.textContent) title.append(detail);
    label.append(box, title);
    rows.append(label);
  }
  el("results").append(rows);
  selection();
}

async function run(work, progress = "") {
  if (busy) return;
  busy = true;
  render(state);
  el("status").textContent = progress;
  try {
    await work();
    el("status").textContent = "";
  } catch (error) {
    el("status").textContent = error.message;
  } finally {
    busy = false;
    render((await chrome.storage.session.get(String(view.id)))[view.id]);
  }
}

async function send(action, options = {}) {
  const reply = await chrome.runtime.sendMessage({ action, ...options });
  if (reply.error) throw new Error(reply.error);
}

el("setup").addEventListener("submit", event => {
  event.preventDefault();
  run(() => send("start", { additionalPages: el("limit").valueAsNumber }));
});
el("source").addEventListener("click", () => run(() => chrome.tabs.update(state.sourceId, { active: true })));
el("pause").addEventListener("click", () => run(() => send("pause")));
el("resume").addEventListener("click", () => run(() => send("resume")));
el("clear").addEventListener("click", () => run(async () => {
  await send("clear");
  customFolder = null;
  sessionStorage.removeItem("downloadFolder");
}));
el("import").addEventListener("click", () => el("files").click());
el("files").addEventListener("change", () => {
  const files = Array.from(el("files").files);
  el("files").value = "";
  if (!files.length) return;
  run(async () => {
    const contents = await Promise.all(files.map(file => file.text()));
    await send("import", { text: contents.join("\n") });
  }, "Reading URL lists…");
});
el("all").addEventListener("change", event => {
  if (event.target.checked) excluded.clear();
  else for (const link of state.links) excluded.add(link.url);
  render(state);
});
el("download").addEventListener("click", () => {
  const urls = selection().filter(canDownload).map(link => link.url);
  run(async () => {
    const folder = validateFolder(el("folder").value);
    const quiet = el("quiet").checked && await chrome.permissions.request({ permissions: ["downloads.ui"] }).catch(() => false);
    if (!quiet) {
      el("quiet").checked = false;
      sessionStorage.setItem("quiet", "off");
    }
    await send("download", { urls, folder, quiet });
  }, "Starting download batch…");
});
el("folder").addEventListener("input", () => {
  customFolder = el("folder").value;
  sessionStorage.setItem("downloadFolder", customFolder);
});
el("quiet").addEventListener("change", () => sessionStorage.setItem("quiet", el("quiet").checked ? "on" : "off"));
el("export").addEventListener("click", () => {
  const text = formatList(selection());
  run(async () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    try {
      await chrome.downloads.download({ url, filename: "file_links.txt", conflictAction: "uniquify" });
    } finally {
      URL.revokeObjectURL(url);
    }
  });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "session" || !changes[view.id]) return;
  if (busy) showProgress(changes[view.id].newValue);
  else render(changes[view.id].newValue);
});
render((await chrome.storage.session.get(String(view.id)))[view.id]);

import { storage, read, inOrder } from "./session.js";
import { canDownload, validateFolder } from "./folders.js";

const ownerKey = id => "download:" + id;
const maxActive = 3;

// Chrome's switch is profile-wide. Each quiet workspace holds one share.
export function quietMode(viewId, enabled) {
  return inOrder("quiet", async () => {
    const owners = await read("quietViews") || [];
    if (owners.includes(viewId) === enabled) return;
    const next = enabled ? [...owners, viewId] : owners.filter(id => id !== viewId);
    if (enabled) {
      await storage.set({ quietViews: next });
      try {
        if (!owners.length) await chrome.downloads.setUiOptions({ enabled: false });
      } catch (error) {
        await storage.set({ quietViews: owners });
        throw error;
      }
      return;
    }
    try {
      if (!next.length) await chrome.downloads.setUiOptions({ enabled: true });
    } finally {
      await storage.set({ quietViews: next });
    }
  });
}

// Use Chrome's suggested basename, including names supplied by Content-Disposition.
// Filename determination can run before download() returns its ID.
chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  if (item.byExtensionId !== chrome.runtime.id) return;
  if (item.url.startsWith("blob:" + chrome.runtime.getURL(""))) {
    suggest({ filename: "file_links.txt", conflictAction: "uniquify" });
    return;
  }
  if (!/^https?:/.test(item.url)) return;
  const key = ownerKey(item.id);
  storage.get([key, "launching"]).then(records => {
    const job = records[key] || (records.launching?.url === item.url && records.launching);
    const basename = item.filename.split(/[/\\]/).pop();
    if (job?.folder && basename) suggest({ filename: job.folder + "/" + basename, conflictAction: "uniquify" });
    else suggest();
  }, () => suggest());
  return true;
});

async function launch(viewId, state, link) {
  await inOrder("launch", async () => {
    const job = { viewId, folder: state.batch.folder, url: link.url };
    await storage.set({ launching: job });
    try {
      const id = await chrome.downloads.download({ url: link.url, saveAs: false, conflictAction: "uniquify" });
      link.downloadId = id;
      link.transfer = "active";
      await storage.set({ [ownerKey(id)]: job, [viewId]: state });
    } finally {
      await storage.remove("launching");
    }
  });
}

async function refresh(link) {
  const [item] = await chrome.downloads.search({ id: link.downloadId });
  if (item?.state === "in_progress") return item;
  link.transfer = item?.state === "complete" ? "complete" : "failed";
  if (link.transfer === "failed") link.error = item?.error || "Removed from Chrome downloads";
  return item;
}

async function advance(viewId, state) {
  const batch = state.batch;
  const items = state.links.filter(link => link.batchId === batch.id);
  let active = items.filter(link => link.transfer === "active").length;
  for (const link of items) {
    if (active >= maxActive) break;
    if (link.transfer !== "waiting") continue;
    try {
      await launch(viewId, state, link);
      await refresh(link); // A very small file can finish before the ID was recorded.
      if (link.transfer === "active") active++;
    } catch (error) {
      link.transfer = "failed";
      link.error = error.message;
    }
  }
  batch.running = active > 0;
  if (!batch.running) {
    await quietMode(viewId, false).catch(console.warn);
  }
  if (state.detached && !batch.running) await storage.remove(String(viewId));
  else await storage.set({ [viewId]: state });
  // Persist terminal states before dropping their event routing information.
  if (!batch.running) {
    const keys = items.filter(link => link.downloadId !== undefined).map(link => ownerKey(link.downloadId));
    if (keys.length) await storage.remove(keys);
  }
}

export async function startBatch(viewId, state, urls, folder, quiet) {
  if (state.batch?.running) throw new Error("A download batch is already running.");
  const selected = new Set(urls);
  const items = state.links.filter(link => selected.has(link.url) && canDownload(link));
  if (!items.length) return;
  const batch = { id: crypto.randomUUID(), folder: validateFolder(folder), running: true, quiet: false };
  state.batch = batch;
  for (const link of items) {
    link.batchId = batch.id;
    link.transfer = "waiting";
    delete link.downloadId;
    delete link.error;
  }
  await storage.set({ [viewId]: state });
  if (quiet) {
    try {
      await quietMode(viewId, true);
      batch.quiet = true;
    } catch {
      batch.uiMessage = "The browser’s download UI is enabled.";
    }
  }
  await advance(viewId, state);
}

async function changed(id) {
  const job = await read(ownerKey(id));
  if (!job) return;
  await inOrder(job.viewId, async () => {
    const state = await read(job.viewId);
    const link = state?.links.find(entry => entry.downloadId === id && entry.transfer === "active");
    if (!link) return;
    const item = await refresh(link);
    if (link.transfer === "active") {
      if (item.danger && !["safe", "accepted", "deepScannedSafe", "allowlistedByPolicy"].includes(item.danger)) {
        await quietMode(job.viewId, false).catch(console.warn);
        state.batch.quiet = false;
        state.batch.uiMessage = "Check Chrome downloads for a file awaiting review.";
        await storage.set({ [job.viewId]: state });
      }
      return;
    }
    await advance(job.viewId, state);
  });
}

chrome.downloads.onChanged.addListener(delta => {
  if (delta.state || delta.danger) changed(delta.id).catch(console.error);
});
chrome.downloads.onErased.addListener(id => changed(id).catch(console.error));

// Reconcile jobs after an MV3 service worker wakes between download events.
export async function recoverBatches() {
  const saved = await storage.get(null);
  for (const viewId of saved.quietViews || []) {
    if (!saved[viewId]?.batch?.running || saved[viewId]?.detached) {
      await quietMode(viewId, false).catch(console.warn);
    }
  }
  for (const [key, entry] of Object.entries(saved)) {
    if (!/^\d+$/.test(key) || !entry?.batch?.running) continue;
    const viewId = Number(key);
    await inOrder(viewId, async () => {
      const state = await read(viewId);
      if (!state?.batch?.running) return;
      for (const link of state.links) {
        if (link.transfer === "active") await refresh(link);
      }
      await advance(viewId, state);
    });
  }
}

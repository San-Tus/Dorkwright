import { capturePage } from "./results.js";
import { parseList, mergeLinks } from "./lists.js";
import { storage, read, inOrder } from "./session.js";
import { startBatch, quietMode, recoverBatches } from "./batches.js";

const workspaceUrl = chrome.runtime.getURL("workspace.html");
const sourceKey = tabId => "source:" + tabId;

function emptyList(sourceId) {
  return { sourceId, links: [], offsets: [], limit: 0, search: null, query: "", notice: "" };
}

chrome.action.onClicked.addListener(tab => {
  inOrder(sourceKey(tab.id), async () => {
    if (tab.url === workspaceUrl) return;
    const key = sourceKey(tab.id);
    const viewId = await read(key);
    if (viewId && (await chrome.tabs.get(viewId).catch(() => null))?.url === workspaceUrl) {
      await chrome.tabs.update(viewId, { active: true });
      return;
    }
    const view = await chrome.tabs.create({ url: workspaceUrl, windowId: tab.windowId, index: tab.index + 1 });
    await storage.set({ [key]: view.id, [view.id]: emptyList(tab.id) });
  }).catch(console.error);
});

async function savePaging(viewId, state, phase, notice, expectedOffset = null) {
  Object.assign(state, { phase, notice, expectedOffset });
  await storage.set({ [viewId]: state });
  const text = phase === "running" ? String(state.offsets.length) : phase === "paused" ? "Hold" : "Done";
  await chrome.action.setBadgeText({ tabId: state.sourceId, text }).catch(() => {});
}

async function collect(viewId, state, limit) {
  if (!state.sourceId) throw new Error("Open Dorkwright from a Google results tab to collect pages.");
  const page = await capturePage(state.sourceId, state.search);
  if (state.expectedOffset != null && page.offset !== state.expectedOffset) {
    throw new Error("Google opened a different page than expected. Check the search tab before resuming.");
  }
  state.search = page.search;
  state.query = page.query;
  state.limit = limit;
  if (!state.offsets.includes(page.offset)) state.offsets.push(page.offset);
  mergeLinks(state.links, page.links);
  if (state.offsets.length >= limit) {
    return savePaging(viewId, state, "done", "Collection complete. Review the selected links below.");
  }
  if (!page.next) {
    return savePaging(viewId, state, "done", "No further results page was found. Review the collected links below.");
  }
  if (state.offsets.includes(page.next.offset)) {
    return savePaging(viewId, state, "paused", "The next page was already collected. Check the search tab before resuming.");
  }

  // Persist the expected page before navigation so a restarted worker can continue.
  await savePaging(viewId, state, "running", "", page.next.offset);
  try {
    const source = await chrome.tabs.get(state.sourceId);
    if (source.url !== page.url || source.pendingUrl) throw new Error("The search tab changed before paging could continue.");
    await chrome.tabs.update(state.sourceId, { url: page.next.url });
  } catch (error) {
    await savePaging(viewId, state, "paused", error.message);
  }
}

async function handle(viewId, { action, additionalPages, urls, text, folder, quiet }) {
  const state = await read(viewId) || emptyList(null);
  switch (action) {
    case "start":
      if (state.search) throw new Error("Clear the list before starting another search.");
      if (!Number.isSafeInteger(additionalPages) || additionalPages < 0 || !Number.isSafeInteger(additionalPages + 1)) {
        throw new Error("Enter a whole number of additional pages, zero or greater.");
      }
      return collect(viewId, state, additionalPages + 1);
    case "pause":
      if (state.phase === "running") await savePaging(viewId, state, "paused", "Paging paused. Review the links or resume collection.");
      return;
    case "resume":
      if (state.search && state.phase !== "running" && state.offsets.length < state.limit) {
        await collect(viewId, state, state.limit);
      }
      return;
    case "import": {
      const { links, invalid } = parseList(text);
      const added = mergeLinks(state.links, links);
      state.notice = `Imported ${added} new links. Skipped ${links.length - added} duplicates and ${invalid} invalid lines.`;
      return storage.set({ [viewId]: state });
    }
    case "download":
      return startBatch(viewId, state, urls, folder ?? "", quiet);
    case "clear":
      if (state.batch?.running) throw new Error("Wait for the download batch to finish before clearing the list.");
      await storage.set({ [viewId]: emptyList(state.sourceId) });
      if (state.sourceId) await chrome.action.setBadgeText({ tabId: state.sourceId, text: "" });
      return;
    default:
      throw new Error("Unknown action.");
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.url !== workspaceUrl || !sender.tab) return;
  inOrder(sender.tab.id, () => handle(sender.tab.id, message)).then(
    () => reply({ ok: true }), error => reply({ error: error.message })
  );
  return true;
});

chrome.tabs.onUpdated.addListener((tabId, change, finishedTab) => {
  if (change.status !== "complete") return;
  read(sourceKey(tabId)).then(viewId => {
    if (!viewId) return;
    return inOrder(viewId, async () => {
      const state = await read(viewId);
      if (state?.phase !== "running" || state.sourceId !== tabId) return;
      try {
        const current = await chrome.tabs.get(tabId);
        if (current.status !== "complete" || current.pendingUrl || current.url !== finishedTab.url) return;
        await collect(viewId, state, state.limit);
      } catch (error) {
        await savePaging(viewId, state, "paused", error.message);
      }
    });
  }).catch(console.error);
});

chrome.tabs.onRemoved.addListener(tabId => {
  inOrder(tabId, async () => {
    const state = await read(tabId);
    if (!state) return;
    if (state.batch?.running) {
      state.detached = true;
      state.batch.quiet = false;
      await quietMode(tabId, false).catch(console.warn);
    }
    if (state.sourceId && await read(sourceKey(state.sourceId)) === tabId) {
      await storage.remove(sourceKey(state.sourceId));
      await chrome.action.setBadgeText({ tabId: state.sourceId, text: "" }).catch(() => {});
    }
    if (state.detached) {
      state.sourceId = null;
      await storage.set({ [tabId]: state });
    } else {
      await storage.remove(String(tabId));
    }
  }).catch(console.error);
  inOrder(sourceKey(tabId), async () => {
    const viewId = await read(sourceKey(tabId));
    if (!viewId) return;
    await storage.remove(sourceKey(tabId));
    await inOrder(viewId, async () => {
      const state = await read(viewId);
      if (!state) return;
      state.sourceId = null;
      state.phase = "done";
      state.expectedOffset = null;
      state.notice = "The search tab was closed. You can still import, export, and download links.";
      await storage.set({ [viewId]: state });
    });
  }).catch(console.error);
});

recoverBatches().catch(console.error);

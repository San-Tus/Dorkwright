const panel = document.getElementById("batch");
const bar = document.getElementById("batch-bar");
let generation = 0;
let timer;

export function showProgress(state) {
  clearTimeout(timer);
  const current = ++generation;
  panel.hidden = !state?.batch;
  if (!state?.batch) return;
  const batch = state.batch;
  const items = state.links.filter(link => link.batchId === batch.id);
  const active = items.filter(link => link.transfer === "active");
  const saved = items.filter(link => link.transfer === "complete").length;
  const failed = items.filter(link => link.transfer === "failed").length;
  const waiting = items.length - saved - failed - active.length;
  const destination = batch.folder ? "Downloads/" + batch.folder : "Downloads";
  document.getElementById("batch-title").textContent = batch.running ? "Downloading to " + destination : "Batch finished · " + destination;
  document.getElementById("batch-count").textContent = [
    `${saved} of ${items.length} saved`, active.length && `${active.length} downloading`,
    waiting && `${waiting} waiting`, failed && `${failed} failed`
  ].filter(Boolean).join(" · ");
  document.getElementById("batch-note").textContent = batch.uiMessage || "";
  bar.max = items.length || 1;
  bar.value = saved + failed;
  if (!active.length) return;

  // Chrome doesn't emit byte updates. Poll only the transfers in this batch.
  async function updateBytes() {
    const files = await Promise.all(active.map(link =>
      chrome.downloads.search({ id: link.downloadId }).then(([item]) => item).catch(() => null)));
    if (current !== generation) return;
    let fraction = 0;
    for (const file of files) {
      if (file?.totalBytes > 0) fraction += Math.min(file.bytesReceived / file.totalBytes, 0.99);
    }
    bar.value = saved + failed + fraction;
    timer = setTimeout(updateBytes, 1000);
  }
  updateBytes();
}

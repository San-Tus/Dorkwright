export const storage = chrome.storage.session;
export const read = async key => (await storage.get(String(key)))[key];

const pending = new Map();
export function inOrder(key, work) {
  const previous = pending.get(key) || Promise.resolve();
  const task = previous.catch(() => {}).then(work);
  pending.set(key, task);
  const release = () => {
    if (pending.get(key) === task) pending.delete(key);
  };
  task.then(release, release);
  return task;
}

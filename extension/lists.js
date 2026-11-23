// Dorkwright's CLI writes one URL per UTF-8 line.
export function parseList(text) {
  const links = [];
  let invalid = 0;
  for (const line of text.split(/\r\n|[\r\n]/)) {
    const value = line.trim();
    if (!value) continue;
    try {
      if (!/^https?:\/\//i.test(value) || /\s/.test(value)) throw new Error();
      const url = new URL(value);
      if (url.username || url.password) throw new Error();
      url.hash = "";
      links.push({ url: url.href });
    } catch {
      invalid++;
    }
  }
  return { links, invalid };
}

export function mergeLinks(existing, incoming) {
  const byUrl = new Map(existing.map(link => [link.url, link]));
  const before = byUrl.size;
  for (const link of incoming) {
    const found = byUrl.get(link.url);
    if (found) {
      if (!found.title && link.title) found.title = link.title;
    } else {
      byUrl.set(link.url, link);
      existing.push(link);
    }
  }
  return byUrl.size - before;
}

export function formatList(links) {
  return links.map(link => link.url + "\n").join("");
}

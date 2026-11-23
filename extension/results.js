function identifySearch(rawUrl) {
  if (!rawUrl) return null;
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const query = url.searchParams.get("q")?.trim();
  const offset = Number(url.searchParams.get("start") || 0);
  const google = /^(?:www\.)?google\.(?:com|[a-z]{2}|(?:com|co)\.[a-z]{2})$/;
  if (url.protocol !== "https:" || !google.test(url.hostname) ||
      url.pathname !== "/search" || !query || url.username || url.password ||
      !Number.isSafeInteger(offset) || offset < 0) return null;

  const filters = ["tbm", "udm", "tbs"].map(key => url.searchParams.get(key) || "");
  const search = JSON.stringify([url.origin, query, ...filters]);
  return { query, search, offset: String(offset) };
}

// Chrome runs this function in the tab, independently of this module.
function readResults(expectedUrl) {
  if (location.href !== expectedUrl) return null;
  const verification = document.querySelectorAll('form#captcha-form, form[action*="/sorry/"], iframe[src*="/recaptcha/"]');
  if ([...verification].some(item => item.getClientRects().length && getComputedStyle(item).visibility === "visible")) {
    return { verification: true };
  }
  const root = document.querySelector("#rso") || document.querySelector("#search");
  const results = new Map();
  for (const heading of root?.querySelectorAll("h3") || []) {
    if (!heading.getClientRects().length || getComputedStyle(heading).visibility !== "visible" ||
        heading.closest("#tads, #bottomads, [data-text-ad], [hidden], [aria-hidden=true]")) continue;
    const anchor = heading.closest("a[href]") || heading.querySelector("a[href]");
    if (!anchor) continue;
    try {
      let url = new URL(anchor.href);
      if (url.origin === location.origin && url.pathname === "/url") {
        url = new URL(url.searchParams.get("url") || url.searchParams.get("q"));
      }
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) continue;
      if (url.origin === location.origin && /^\/(search|url|sorry|aclk)(\/|$)/.test(url.pathname)) continue;
      url.hash = "";
      const title = heading.innerText.trim();
      if (title && !results.has(url.href)) results.set(url.href, { title, url: url.href });
    } catch {
      // Some Google redirect links have no readable destination.
    }
  }
  const nextControl = 'a#pnnext[href], #pnnext a[href], a[rel~="next" i][href], a[aria-label="Next" i][href], a[aria-label="Next page" i][href]';
  const pagination = document.querySelectorAll(nextControl + ', nav a[href], [role="navigation"] a[href]');
  const nextUrls = [...pagination]
    .filter(a => a.matches(nextControl) || /^\p{Decimal_Number}+$/u.test(a.innerText.trim()))
    .filter(a => a.getClientRects().length && getComputedStyle(a).visibility === "visible" &&
      !a.closest('[hidden], [aria-hidden="true"], [aria-disabled="true"]'))
    .map(a => a.href);
  return { links: [...results.values()], nextUrls };
}

export async function capturePage(tabId, expectedSearch) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url) throw new Error("Click Dorkwright on the Google results tab again to grant access to that tab.");
  const page = identifySearch(tab.url);
  if (!page) throw new Error("Open a Google results page. Complete any verification in that tab.");
  if (expectedSearch && page.search !== expectedSearch) {
    throw new Error("Return to the original search or clear this collection to start another.");
  }
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId }, func: readResults, args: [tab.url]
  });
  if (frame?.result?.verification) throw new Error("Complete Google verification in the search tab, then resume collection.");
  if (!frame?.result?.links?.length) {
    throw new Error("No readable result links yet. Wait for the results to appear and try again.");
  }
  let next = null;
  for (const url of frame.result.nextUrls) {
    const candidate = identifySearch(url);
    if (candidate?.search !== page.search || Number(candidate.offset) <= Number(page.offset)) continue;
    if (!next || Number(candidate.offset) < Number(next.offset)) next = { url, offset: candidate.offset };
  }
  return { ...page, url: tab.url, links: frame.result.links, next };
}

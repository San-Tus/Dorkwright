export function validateFolder(value) {
  const name = value.trim();
  if (name && (name.length > 255 || /[<>:"/\\|?*\x00-\x1f]/.test(name) || name.endsWith(".") ||
      /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name))) {
    throw new Error("Use one folder name of up to 255 characters, without path separators or reserved filename characters.");
  }
  return name;
}

export function suggestedFolder(query, firstUrl) {
  const site = query?.match(/(?:^|\s)site:(?:https?:\/\/)?([\w.-]+)/i)?.[1];
  const domain = site || (firstUrl && new URL(firstUrl).hostname);
  const name = domain?.replace(/^www\./i, "").replace(/:/g, "_").replace(/\.+$/, "");
  try {
    return validateFolder(name || "Dorkwright");
  } catch {
    return "Dorkwright";
  }
}

export const canDownload = link => link.downloadId === undefined || link.transfer === "failed";

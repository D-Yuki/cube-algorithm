import { resolveThumbnail } from "../core/thumbnail.js";

const resolvedCache = new Map();

export function resolveThumbnailCached(group, algorithm, appOrientation) {
  const key = JSON.stringify([group?.thumbnail, algorithm?.command, algorithm?.initial, algorithm?.thumbnail, appOrientation]);
  if (!resolvedCache.has(key)) {
    resolvedCache.set(key, resolveThumbnail({ group, algorithm, appOrientation }).catch((error) => ({
      ok: false,
      error: error instanceof Error ? error.message : "サムネイルを生成できませんでした。",
    })));
    if (resolvedCache.size > 256) resolvedCache.delete(resolvedCache.keys().next().value);
  }
  return resolvedCache.get(key);
}

export function createThumbnailSvg(svg, { interactive = false } = {}) {
  if (!svg) return null;
  const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = parsed.documentElement;
  if (root.localName !== "svg" || parsed.querySelector("parsererror")) return null;
  if (interactive) {
    root.setAttribute("role", "group");
    root.setAttribute("aria-label", "色を変更するマス");
  }
  return document.importNode(root, true);
}
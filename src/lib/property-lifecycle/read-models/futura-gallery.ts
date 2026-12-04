export function isFuturaPublication(rawUrl: string, key: string): boolean {
  if (!/^\d+$/.test(key)) return false;
  try {
    const url = new URL(rawUrl);
    return url.protocol === "https:" && ["www.futurabitonto.it", "futurabitonto.it"].includes(url.host) &&
      url.pathname === "/web/immobile_dettaglio.asp" && url.searchParams.get("cod_annuncio") === key;
  } catch {
    return false;
  }
}

/** Use the compact snapshot's URLs directly and leave photo binaries at the publisher. */
export function futuraGalleryImages(assets: unknown, key: string | undefined): string[] {
  if (!key || !/^\d+$/.test(key) || !Array.isArray(assets)) return [];
  const exterior = new Set<string>();
  const interiors = new Set<string>();
  for (const asset of assets) {
    if (asset?.kind !== "IMAGE" || typeof asset.url !== "string") continue;
    try {
      const url = new URL(asset.url);
      if (url.protocol !== "https:" || url.host !== "agestanet.risorseimmobiliari.it" ||
          url.username || url.password || !url.pathname.startsWith(`/public/annunci/10116/${key}/`) ||
          !/\.(?:jpe?g|png|webp)$/i.test(url.pathname)) continue;
      url.search = "";
      url.hash = "";
      const group = asset.metadata?.exteriorPhotoHint === true || /balcon|terrazz|facciat|prospett|estern|panoram/i.test(url.pathname)
        ? exterior : interiors;
      group.add(url.href);
    } catch { /* malformed gallery asset */ }
  }
  return [...new Set([...exterior, ...interiors])].slice(0, 24);
}

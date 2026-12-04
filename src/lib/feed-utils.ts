const TINYLYTICS_PIXEL_URL =
  "https://tinylytics.app/pixel/7vP3rWZsVnwMyLpSbFxs.gif";

export const FEED_ITEM_LIMIT = 50;

export function makeFeedUrlsAbsolute(html: string, siteUrl: string): string {
  const origin = siteUrl.replace(/\/$/, "");
  return html.replace(
    /\b(href|src)=(["'])(\/(?!\/)[^"']*)\2/gi,
    (_match, attr: string, quote: string, path: string) =>
      `${attr}=${quote}${origin}${path}${quote}`,
  );
}

export function addFeedTrackingPixel(html: string, path: string): string {
  const pixelUrl = new URL(TINYLYTICS_PIXEL_URL);
  pixelUrl.searchParams.set("path", path);

  return `${html}<img src="${pixelUrl}" alt="" width="1" height="1" />`;
}

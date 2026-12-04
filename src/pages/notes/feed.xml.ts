import rss from "@astrojs/rss";
import type { APIContext } from "astro";
import { FEED_ITEM_LIMIT, makeFeedUrlsAbsolute } from "../../lib/feed-utils";
import { publicNotes } from "../../lib/live-notes";
import { getNoteUrl, plaintextExcerpt } from "../../lib/note-utils";
import { cacheNotes } from "../../lib/notes-cache";
import { noteFeedHtml } from "../../lib/render-note";

export const prerender = false;
export async function GET(context: APIContext) {
  try {
    const site = (context.site || new URL("https://tylerbutler.com")).origin;
    const notes = (await publicNotes()).slice(0, FEED_ITEM_LIMIT);
    const response = await rss({
      title: "Tyler Butler — Notes",
      description: "Short-form notes by Tyler Butler.",
      site,
      xmlns: { atom: "http://www.w3.org/2005/Atom" },
      items: await Promise.all(
        notes.map(async (note) => ({
          pubDate: note.data.date,
          description:
            note.data.summary ?? plaintextExcerpt(note.body ?? "", 200),
          content: makeFeedUrlsAbsolute(await noteFeedHtml(note), site),
          link: `${getNoteUrl(note)}/`,
          ...(note.data.title ? { title: note.data.title } : {}),
        })),
      ),
      customData: `<language>en-us</language><atom:link href="${site}/notes/feed.xml" rel="self" type="application/rss+xml" />`,
    });
    cacheNotes(context);
    return response;
  } catch {
    context.cache.set(false);
    return new Response("Notes feed unavailable.", {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
}

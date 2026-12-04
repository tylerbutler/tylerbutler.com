import { getCollection, render } from "astro:content";
import mdxRenderer from "@astrojs/mdx/server.js";
import rss from "@astrojs/rss";
import type { APIContext } from "astro";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import sanitizeHtml from "sanitize-html";
import { getArticleDisplayTitle, getArticleUrl } from "../lib/article-utils";
import { includeDraft } from "../lib/draft-utils";
import {
  addFeedTrackingPixel,
  FEED_ITEM_LIMIT,
  makeFeedUrlsAbsolute,
} from "../lib/feed-utils";

export async function GET(context: APIContext) {
  const site = (context.site || new URL("https://tylerbutler.com")).toString();
  const siteUrl = site.replace(/\/$/, "");

  const articles = await getCollection("articles", ({ data }) =>
    includeDraft(data),
  );

  const sortedArticles = articles
    .sort(
      (a, b) =>
        new Date(b.data.date).getTime() - new Date(a.data.date).getTime(),
    )
    .slice(0, FEED_ITEM_LIMIT);

  // Create container for rendering components
  const container = await AstroContainer.create();
  container.addServerRenderer({ renderer: mdxRenderer });

  return rss({
    title: "Tyler Butler",
    description:
      "Personal website and blog of Tyler Butler, featuring articles on technology, programming, and more.",
    site: context.site || "https://tylerbutler.com",
    xmlns: { atom: "http://www.w3.org/2005/Atom" },
    items: await Promise.all(
      sortedArticles.map(async (article) => {
        const title = getArticleDisplayTitle(article);
        // Render the article content using Astro's unified markdown pipeline
        const { Content } = await render(article);
        const html = await container.renderToString(Content);
        const path = `${getArticleUrl(article)}/`;

        return {
          title,
          pubDate: article.data.date,
          description: article.data.excerpt || title,
          content: addFeedTrackingPixel(
            makeFeedUrlsAbsolute(
              sanitizeHtml(html, {
                allowedTags: sanitizeHtml.defaults.allowedTags.concat(["img"]),
              }),
              siteUrl,
            ),
            path,
          ),
          link: path,
        };
      }),
    ),
    customData: `<language>en-us</language><atom:link href="${siteUrl}/feed.xml" rel="self" type="application/rss+xml" />`,
  });
}

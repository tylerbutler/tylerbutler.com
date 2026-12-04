import fs from "node:fs";
import path from "node:path";
import { unified } from "@astrojs/markdown-remark";
import mdx from "@astrojs/mdx";
import netlify from "@astrojs/netlify";
import { cacheNetlify } from "@astrojs/netlify/cache";
import sitemap from "@astrojs/sitemap";
import { defineConfig } from "astro/config";
import brokenLinksChecker from "astro-broken-links-checker";
import icon from "astro-icon";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import rehypeExpressiveCode from "rehype-expressive-code";
import { rehypeFootnotes } from "rehype-footnotes";
import rehypeSlug from "rehype-slug";
import remarkGithubBlockquoteAlert from "remark-github-blockquote-alert";
import { remarkLazyLinks } from "remark-lazy-links";
import { remarkShiftHeadings } from "remark-shift-headings";
import { visualizer } from "rollup-plugin-visualizer";
import { downloadFonts } from "./scripts/download-fonts.ts";
import { indexNotes } from "./scripts/index-notes.ts";
import { prepareNotes } from "./scripts/prepare-notes.ts";
import { prepareOgAssets } from "./scripts/prepare-og-assets.ts";
import { publishFontSubsets } from "./scripts/publish-font-subsets.ts";
import { articleRedirects } from "./src/lib/article-redirects.ts";
import { expressiveCodeConfig } from "./src/lib/markdown-utils.ts";
import { rehypeMarkBrokenLinks } from "./src/lib/rehype-mark-broken-links.ts";
import { rehypeTagExternalLinks } from "./src/lib/rehype-tag-external-links.ts";
import { rehypeWrapTables } from "./src/lib/rehype-wrap-tables.ts";
import { viteDotLottie } from "./src/lib/vite-plugin-dotlottie.ts";

const fontDownloader = () => ({
  name: "font-downloader",
  hooks: {
    "astro:build:start": async () => {
      try {
        await downloadFonts();
      } catch (error) {
        const isProduction =
          process.env.NODE_ENV === "production" ||
          process.env.NETLIFY === "true";

        if (isProduction) {
          throw error;
        }
        console.warn(
          "⚠️  Font download failed (local development will use the last downloaded sources):",
          (error as Error).message,
        );
      }
      await prepareOgAssets();
    },
  },
});

const fontSubsetPublisher = () => ({
  name: "font-subset-publisher",
  hooks: {
    "astro:build:done": async ({ dir }: { dir: URL }) => {
      await publishFontSubsets(dir);
    },
  },
});

const pagefindDevServer = () => ({
  name: "pagefind-dev-server",
  configureServer(server: {
    middlewares: {
      use: (
        handler: (
          req: { url?: string },
          res: {
            setHeader: (k: string, v: string) => void;
          } & NodeJS.WritableStream,
          next: () => void,
        ) => void,
      ) => void;
    };
  }) {
    const pagefindDir = path.resolve("dist/pagefind");
    const contentTypes: Record<string, string> = {
      ".js": "application/javascript",
      ".css": "text/css",
      ".json": "application/json",
      ".wasm": "application/wasm",
    };
    let warned = false;
    server.middlewares.use((req, res, next) => {
      if (!req.url?.startsWith("/pagefind/")) return next();
      const rel = req.url.replace(/^\/pagefind\//, "").split("?")[0];
      const filePath = path.join(pagefindDir, rel);
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        if (!warned) {
          console.warn(
            "⚠️  /pagefind/ not found — run `pnpm build` once to enable dev-mode search",
          );
          warned = true;
        }
        return next();
      }
      const ext = path.extname(filePath).toLowerCase();
      res.setHeader(
        "Content-Type",
        contentTypes[ext] ?? "application/octet-stream",
      );
      fs.createReadStream(filePath).pipe(res);
    });
  },
});

const pagefindIntegration = () => ({
  name: "pagefind-integration",
  hooks: {
    "astro:build:done": async ({ dir }: { dir: URL }) => {
      try {
        console.log("🔍 Building Pagefind search index...");
        await indexNotes(dir);
        console.log("✅ Pagefind search index built successfully");
      } catch (error) {
        console.error("❌ Pagefind indexing failed:", (error as Error).message);
        throw error;
      }
    },
  },
});

// https://astro.build/config
export default defineConfig({
  site: "https://tylerbutler.com",
  compressHTML: true,

  adapter: netlify({
    imageCDN: false,
    includeFiles: [
      ".cache/og-assets/adelle-700-normal.otf",
      ".cache/og-assets/adelle-400-italic.otf",
      ".cache/og-assets/idlewild-light.ttf",
      ".cache/og-assets/lato-700.ttf",
      "public/bg-hq.webp",
    ],
  }),
  output: "static",
  cache: { provider: cacheNetlify() },
  // Middleware keeps Origin checks except for token-authenticated publishing.
  security: { checkOrigin: false },

  integrations: [
    {
      name: "notes-baseline",
      hooks: {
        "astro:config:setup": async () => {
          await prepareNotes();
        },
      },
    },
    icon(),
    fontDownloader(),
    fontSubsetPublisher(),
    pagefindIntegration(),
    articleRedirects(),
    sitemap({
      filter: (page) =>
        !page.endsWith("/link-not-available/") &&
        !page.endsWith("/search/") &&
        !page.endsWith("/404/"),
    }),
    mdx(),
    brokenLinksChecker({
      checkExternalLinks: false,
    }),
  ],
  image: {
    responsiveStyles: true,
    layout: "constrained", // Generates srcset for responsive images
  },
  markdown: {
    processor: unified({
      remarkPlugins: [
        // Process lazy links first, before other transformations
        // Use [remarkLazyLinks, { persist: true }] to write changes back to source files
        remarkLazyLinks,
        [remarkGithubBlockquoteAlert, { tagName: "blockquote" }],
        remarkShiftHeadings,
      ],
      rehypePlugins: [
        rehypeFootnotes,
        rehypeSlug,
        [
          rehypeAutolinkHeadings,
          {
            behavior: "wrap",
            properties: {
              className: ["heading-anchor"],
            },
          },
        ],
        [rehypeExpressiveCode, expressiveCodeConfig],
        rehypeWrapTables,
        rehypeMarkBrokenLinks,
        rehypeTagExternalLinks,
      ],
    }),
    syntaxHighlight: false, // Disable Astro's built-in syntax highlighting to use Expressive Code
  },

  build: {
    assets: "assets",
  },

  vite: {
    ssr: {
      // noExternal: ["simple-icons-astro"],
    },
    optimizeDeps: {
      exclude: [
        // "@fontsource/lato",
      ],
    },
    build: {
      assetsInlineLimit(filePath: string) {
        // Never inline .lottie or .wasm binaries — serve them as separate cached assets.
        if (filePath.endsWith(".lottie") || filePath.endsWith(".wasm"))
          return false;
        return undefined; // default for everything else
      },
    },
    plugins: [
      viteDotLottie(),
      pagefindDevServer(),
      // Only generate bundle analysis in production builds
      process.env.NODE_ENV === "production" &&
        visualizer({
          filename: "dist/bundle-analysis.html",
          open: false,
          gzipSize: true,
          brotliSize: true,
          template: "treemap", // treemap, sunburst, network
        }),
    ].filter(Boolean),
  },
});

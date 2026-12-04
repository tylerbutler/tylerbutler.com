/**
 * Littlefoot.js initialization script.
 * Lazily loads littlefoot JS and CSS only on pages containing footnotes.
 */
import littlefootCssUrl from "littlefoot/dist/littlefoot.css?url";

export async function initializeLittlefoot() {
  const hasFootnotes = document.querySelector(
    'a[rel="footnote"], .footnotes, .footnotes-section',
  );
  if (!hasFootnotes) return;

  try {
    if (!document.querySelector(`link[href="${littlefootCssUrl}"]`)) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = littlefootCssUrl;
      document.head.appendChild(link);
    }

    const { littlefoot } = await import("littlefoot");

    document.body.classList.add("littlefoot-active");

    littlefoot({
      allowDuplicates: false,
      allowMultiple: false,
      dismissDelay: 100,
      dismissOnUnhover: true,
      hoverDelay: 250,
      scope: "body",
    });
  } catch (error) {
    console.warn("Failed to initialize Littlefoot.js:", error);
    document.body.classList.remove("littlefoot-active");
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => {
    void initializeLittlefoot();
  });
} else {
  void initializeLittlefoot();
}

document.addEventListener("astro:page-load", () => {
  void initializeLittlefoot();
});

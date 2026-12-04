import type { Element, Parent, Root } from "hast";
import { visit } from "unist-util-visit";

/**
 * Wraps Markdown <table> elements in a keyboard-focusable horizontal scroll
 * container so wide tables scroll cleanly on narrow viewports without setting
 * `display: block` on <table> (which breaks ARIA table semantics in Safari/VoiceOver).
 */
export function rehypeWrapTables() {
  return (tree: Root) => {
    visit(
      tree,
      "element",
      (node: Element, index, parent: Parent | undefined) => {
        if (node.tagName !== "table" || index === undefined || !parent) return;

        const parentEl =
          parent.type === "element" ? (parent as Element) : undefined;
        if (
          parentEl?.tagName === "div" &&
          Array.isArray(parentEl.properties?.className) &&
          parentEl.properties.className.includes("table-wrapper")
        ) {
          return;
        }

        const wrapper: Element = {
          type: "element",
          tagName: "div",
          properties: {
            className: ["table-wrapper"],
            role: "region",
            tabIndex: 0,
            "aria-label": "Scrollable table",
          },
          children: [node],
        };

        parent.children[index] = wrapper;
      },
    );
  };
}

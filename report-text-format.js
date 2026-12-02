(function (root) {
  "use strict";

  const formattingTags = new Set("b blockquote del em h1 h2 h3 i li mark ol s small strike strong sub sup u ul".split(" "));
  const tags = new Set(["a", "br", "code", "div", "hr", "p", "span", ...formattingTags]);
  const htmlNamespace = "http://www.w3.org/1999/xhtml";
  const color = /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|[a-z]{1,30}|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([a-z0-9\s.,%+/-]+\))$/i;
  const properties = {
    "color": color,
    "background-color": color,
    "font-weight": /^(?:normal|bold|bolder|lighter|[1-9]\d{0,2}|1000)$/,
    "font-style": /^(?:normal|italic|oblique)$/,
    "text-align": /^(?:left|right|center|justify|start|end|match-parent)$/,
    "text-decoration-line": /^(?:none|(?:underline|line-through|overline)(?: (?:underline|line-through|overline)){0,2})$/,
    "text-decoration-style": /^(?:solid|double|dotted|dashed|wavy)$/,
    "text-decoration-color": color,
  };

  function normalizeStyles(styles) {
    const pairs = Object.entries(properties).flatMap(([key, pattern]) => {
      const value = styles?.[key];
      return typeof value === "string" && value.length <= 128 && pattern.test(value) ? [[key, value]] : [];
    });
    return pairs.length ? Object.fromEntries(pairs) : undefined;
  }

  function readStyles(node) {
    const color = node.localName === "font" && node.getAttribute("color")?.trim();
    const align = node.getAttribute("align")?.trim().toLowerCase();
    if (!node.hasAttribute("style") && !color && !align) return;
    const style = node.style;
    const styles = Object.fromEntries(Object.keys(properties).map(key => [key, style?.getPropertyValue(key)]));
    if (!styles.color) styles.color = color;
    if (!styles["text-align"]) styles["text-align"] = align;
    return normalizeStyles(styles);
  }

  function applyStyles(node, styles) {
    for (const [key, value] of Object.entries(styles || {})) node.style.setProperty(key, value);
  }

  function normalizeLegacyFont(node) {
    if (node.localName !== "font" || node.namespaceURI !== htmlNamespace) return node;
    const span = node.ownerDocument.createElement("span");
    applyStyles(span, readStyles(node));
    span.append(...node.childNodes);
    node.replaceWith(span);
    return span;
  }

  const isTextElement = node => node.namespaceURI === htmlNamespace && tags.has(node.localName);

  function mapAttachments(fragments, map) {
    return fragments.map(fragment => {
      if (fragment.type === "attachment") return map(fragment);
      if (fragment.children) return { ...fragment, children: mapAttachments(fragment.children, map) };
      return fragment;
    });
  }

  const api = { tags, formattingTags, isTextElement, normalizeStyles, readStyles, applyStyles, normalizeLegacyFont, mapAttachments };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.QaReportTextFormat = api;
})(globalThis);

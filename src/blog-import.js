(() => {
  const DEFAULT_ARTICLE_SELECTORS = [
    "article",
    "main",
    '[role="main"]',
    ".post-content",
    ".entry-content",
    ".article-content",
    ".article-body",
    ".post-body",
    ".content",
    ".markdown-body",
    ".prose"
  ];

  const BOILERPLATE_WORD_RE =
    /(^|[-_\s])(ad|ads|advert|advertisement|aside|banner|breadcrumb|comment|comments|cookie|footer|header|menu|nav|newsletter|promo|recommend|related|share|sidebar|sponsor|subscribe|toc|widget)([-_\s]|$)/i;
  const DROP_TAGS = new Set([
    "script",
    "style",
    "noscript",
    "template",
    "nav",
    "footer",
    "aside",
    "form",
    "button",
    "svg",
    "canvas"
  ]);
  const BLOCK_TAGS = new Set([
    "address",
    "article",
    "aside",
    "blockquote",
    "dd",
    "details",
    "div",
    "dl",
    "dt",
    "figcaption",
    "figure",
    "footer",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hr",
    "iframe",
    "li",
    "main",
    "ol",
    "p",
    "pre",
    "section",
    "table",
    "ul"
  ]);
  const VOID_TAGS = new Set([
    "area",
    "base",
    "br",
    "col",
    "embed",
    "hr",
    "img",
    "input",
    "link",
    "meta",
    "param",
    "source",
    "track",
    "wbr"
  ]);

  function normalizeOptions(options = {}) {
    return {
      url: String(options.url || "").trim(),
      articleSelector: String(options.articleSelector || options.selector || "").trim(),
      removeBoilerplate: options.removeBoilerplate !== false,
      useFirstImageAsCover: options.useFirstImageAsCover !== false,
      appendSourceLink: options.appendSourceLink === true,
      includeFrontmatter: options.includeFrontmatter !== false
    };
  }

  function convertBlogHtmlToMarkdown(html, options = {}) {
    const normalizedOptions = normalizeOptions(options);
    const sourceHtml = String(html || "");
    if (!sourceHtml.trim()) {
      return {
        ok: false,
        error: "Blog HTML is empty.",
        markdown: "",
        title: "",
        images: [],
        tables: [],
        warnings: []
      };
    }

    const documentNode = parseHtmlDocument(sourceHtml);
    const baseUrl = documentBaseUrl(documentNode, normalizedOptions.url);
    const title = cleanTitle(extractDocumentTitle(documentNode));
    const warnings = [];
    const selected = selectArticleRoot(documentNode, normalizedOptions);
    if (!selected.root) {
      return {
        ok: false,
        error: "Could not find article content in this HTML.",
        markdown: "",
        title,
        images: [],
        tables: [],
        warnings
      };
    }
    if (selected.fallback) {
      warnings.push("Article body was not confidently detected; converted the page body as a fallback.");
    }

    const context = {
      baseUrl,
      options: normalizedOptions,
      title,
      titleNorm: normalizeComparisonText(title),
      droppedTitleHeading: false,
      images: [],
      imageGroups: [],
      tables: [],
      warnings
    };
    const bodyMarkdown = normalizeMarkdown(childrenToMarkdown(selected.root, context));
    const firstImage = context.images.find((item) => item.url)?.url || "";
    const frontmatter = normalizedOptions.includeFrontmatter
      ? buildFrontmatter({
          title,
          cover: normalizedOptions.useFirstImageAsCover ? firstImage : ""
        })
      : "";
    const sourceLink = normalizedOptions.appendSourceLink && normalizedOptions.url
      ? `Original: [${escapeLinkText(title || normalizedOptions.url)}](${absoluteUrl(normalizedOptions.url, baseUrl) || normalizedOptions.url})`
      : "";
    const markdown = normalizeMarkdown([frontmatter, bodyMarkdown, sourceLink].filter(Boolean).join("\n\n"));

    return {
      ok: true,
      title,
      markdown,
      rootSelector: selected.selector || "",
      images: context.images,
      imageGroups: context.imageGroups,
      tables: context.tables,
      warnings,
      stats: {
        characters: markdown.length,
        images: context.images.length,
        imageGroups: context.imageGroups.length,
        tables: context.tables.length,
        rootSelector: selected.selector || ""
      }
    };
  }

  function parseHtmlDocument(html) {
    if (typeof DOMParser !== "undefined") {
      const parsed = new DOMParser().parseFromString(String(html || ""), "text/html");
      if (parsed) return parsed;
    }
    return parseSimpleHtmlDocument(html);
  }

  function parseSimpleHtmlDocument(html) {
    const root = simpleElement("#document", {});
    const stack = [root];
    const prepared = String(html || "")
      .replace(/<!doctype[^>]*>/gi, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<script\b[\s\S]*?<\/script>/gi, "")
      .replace(/<style\b[\s\S]*?<\/style>/gi, "");
    const tokenRe = /<\/?[^>]+>|[^<]+/g;
    let match;
    while ((match = tokenRe.exec(prepared))) {
      const token = match[0];
      const parent = stack[stack.length - 1];
      if (!token.startsWith("<")) {
        const value = decodeEntities(token);
        if (value) parent.children.push({ type: "text", value, parent });
        continue;
      }
      if (/^<\//.test(token)) {
        const closing = token.replace(/^<\//, "").replace(/>$/, "").trim().split(/\s+/)[0]?.toLowerCase();
        if (!closing) continue;
        while (stack.length > 1) {
          const current = stack.pop();
          if (current.tagName === closing) break;
        }
        continue;
      }
      const selfClosing = /\/>$/.test(token);
      const tagSource = token.replace(/^</, "").replace(/\/?>$/, "").trim();
      const tagName = tagSource.split(/\s+/)[0]?.toLowerCase();
      if (!tagName || tagName.startsWith("!")) continue;
      const node = simpleElement(tagName, parseAttributes(tagSource.slice(tagName.length)), parent);
      parent.children.push(node);
      if (!selfClosing && !VOID_TAGS.has(tagName)) stack.push(node);
    }
    root.documentElement = firstDescendant(root, "html") || root.children.find(isElementNode) || root;
    root.head = firstDescendant(root, "head") || root;
    root.body = firstDescendant(root, "body") || root.documentElement || root;
    return root;
  }

  function simpleElement(tagName, attrs = {}, parent = null) {
    return {
      type: "element",
      tagName,
      attrs,
      children: [],
      parent
    };
  }

  function parseAttributes(source) {
    const attrs = {};
    const attrRe = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let match;
    while ((match = attrRe.exec(source || ""))) {
      const name = match[1]?.toLowerCase();
      if (!name) continue;
      attrs[name] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
    }
    return attrs;
  }

  function documentBaseUrl(documentNode, fallbackUrl = "") {
    const baseHref = attr(querySelectorFirst(documentNode, "base"), "href");
    return absoluteUrl(baseHref, fallbackUrl) || fallbackUrl || "";
  }

  function extractDocumentTitle(documentNode) {
    const metaTitle =
      metaContent(documentNode, "property", "og:title") ||
      metaContent(documentNode, "name", "twitter:title") ||
      metaContent(documentNode, "name", "title");
    if (metaTitle) return metaTitle;
    const h1 = querySelectorFirst(documentNode, "h1");
    if (h1) return textContent(h1);
    const titleNode = querySelectorFirst(documentNode, "title");
    return titleNode ? textContent(titleNode) : "";
  }

  function metaContent(documentNode, attrName, attrValue) {
    const metas = querySelectorAllGeneric(documentNode, "meta");
    const target = String(attrValue || "").toLowerCase();
    const found = metas.find((node) => String(attr(node, attrName) || "").toLowerCase() === target);
    return found ? attr(found, "content") : "";
  }

  function selectArticleRoot(documentNode, options) {
    const candidates = [];
    const addCandidates = (selector, custom = false) => {
      for (const node of querySelectorAllGeneric(documentNode, selector)) {
        if (!isElementNode(node)) continue;
        candidates.push({ node, selector, custom });
      }
    };

    if (options.articleSelector) addCandidates(options.articleSelector, true);
    for (const selector of DEFAULT_ARTICLE_SELECTORS) addCandidates(selector, false);
    if (!candidates.length) {
      const body = documentNode.body || querySelectorFirst(documentNode, "body") || documentNode.documentElement || documentNode;
      return { root: body, selector: "body", fallback: true };
    }

    const seen = new Set();
    const ranked = [];
    for (const candidate of candidates) {
      if (seen.has(candidate.node)) continue;
      seen.add(candidate.node);
      ranked.push({
        ...candidate,
        score: articleScore(candidate.node, options)
      });
    }
    ranked.sort((a, b) => b.score - a.score);
    const best = ranked[0];
    const body = documentNode.body || querySelectorFirst(documentNode, "body") || documentNode.documentElement || documentNode;
    if (!best || (!best.custom && best.score < 160)) return { root: body, selector: "body", fallback: true };
    return { root: best.node, selector: best.selector, fallback: false };
  }

  function articleScore(node, options) {
    if (shouldDropElement(node, options)) return -1000;
    const text = textContentClean(node, options);
    const length = text.length;
    const paragraphs = descendantCount(node, "p", options);
    const headings = ["h1", "h2", "h3"].reduce((sum, tag) => sum + descendantCount(node, tag, options), 0);
    const images = descendantCount(node, "img", options);
    const tables = descendantCount(node, "table", options);
    const linkText = querySelectorAllGeneric(node, "a").reduce((sum, link) => sum + textContentClean(link, options).length, 0);
    const linkDensity = length ? linkText / length : 0;
    const tag = tagNameOf(node);
    const semanticBonus = tag === "article" ? 180 : tag === "main" ? 140 : 0;
    const classBonus = /\b(post|article|entry|content|markdown|prose)\b/i.test(nodeIdentity(node)) ? 90 : 0;
    const linkPenalty = linkDensity > 0.45 ? Math.round(length * linkDensity) : 0;
    return length + paragraphs * 85 + headings * 45 + images * 45 + tables * 180 + semanticBonus + classBonus - linkPenalty;
  }

  function childrenToMarkdown(node, context) {
    return joinMarkdownBlocks(children(node).map((child) => nodeToMarkdown(child, context)));
  }

  function nodeToMarkdown(node, context) {
    if (isTextNode(node)) return normalizeInlineText(textValue(node));
    if (!isElementNode(node)) return "";
    if (shouldDropElement(node, context.options)) return "";

    const tag = tagNameOf(node);
    if (isWordPressImageGroupNode(node)) {
      const group = imageGroupMarkdown(node, context);
      if (group) return group;
    }
    if (/^h[1-6]$/.test(tag)) {
      const text = normalizeInlineMarkdown(inlineChildrenToMarkdown(node, context));
      if (!text) return "";
      if (tag === "h1" && !context.droppedTitleHeading && normalizeComparisonText(text) === context.titleNorm) {
        context.droppedTitleHeading = true;
        return "";
      }
      return `${"#".repeat(Number(tag.slice(1)))} ${text}`;
    }
    if (tag === "p") return normalizeInlineMarkdown(inlineChildrenToMarkdown(node, context));
    if (tag === "br") return "\n";
    if (tag === "hr") return "---";
    if (tag === "pre") return codeBlockMarkdown(node);
    if (tag === "blockquote") return quoteMarkdown(childrenToMarkdown(node, context) || normalizeInlineMarkdown(inlineChildrenToMarkdown(node, context)));
    if (tag === "ul" || tag === "ol") return listMarkdown(node, context, tag === "ol");
    if (tag === "table") return tableMarkdown(node, context);
    if (tag === "img") return imageMarkdown(node, context);
    if (tag === "iframe") return iframeMarkdown(node, context);

    if (hasBlockChildren(node)) return childrenToMarkdown(node, context);
    return normalizeInlineMarkdown(inlineChildrenToMarkdown(node, context));
  }

  function inlineChildrenToMarkdown(node, context) {
    return children(node).map((child) => nodeToInlineMarkdown(child, context)).join("");
  }

  function nodeToInlineMarkdown(node, context) {
    if (isTextNode(node)) return escapeInlineMarkdown(normalizeInlineText(textValue(node)));
    if (!isElementNode(node)) return "";
    if (shouldDropElement(node, context.options)) return "";

    const tag = tagNameOf(node);
    if (tag === "br") return "\n";
    if (tag === "strong" || tag === "b") {
      const text = normalizeInlineMarkdown(inlineChildrenToMarkdown(node, context));
      return text ? `**${text}**` : "";
    }
    if (tag === "em" || tag === "i") {
      const text = normalizeInlineMarkdown(inlineChildrenToMarkdown(node, context));
      return text ? `*${text}*` : "";
    }
    if (tag === "code") return inlineCodeMarkdown(textContent(node));
    if (tag === "a") return linkMarkdown(node, context);
    if (tag === "img") return imageMarkdown(node, context);
    if (tag === "iframe") return iframeMarkdown(node, context);
    return inlineChildrenToMarkdown(node, context);
  }

  function linkMarkdown(node, context) {
    const href = absoluteUrl(attr(node, "href"), context.baseUrl);
    const label = normalizeInlineMarkdown(inlineChildrenToMarkdown(node, context)) || href;
    if (!href) return label;
    if (isStatusUrl(href) && (!label || normalizeUrlLikeText(label) === normalizeUrlLikeText(href))) return href;
    return `[${escapeLinkText(label)}](${escapeMarkdownUrl(href)})`;
  }

  function imageMarkdown(node, context) {
    const src = imageSource(node, context.baseUrl);
    if (!src) return "";
    const alt = normalizeInlineText(attr(node, "alt") || attr(node, "title") || "image");
    context.images.push({ url: src, alt });
    return imageMarkdownFromSource(src, alt);
  }

  function imageMarkdownFromSource(src, alt = "image") {
    return `![${escapeImageAlt(alt || "image")}](${escapeMarkdownUrl(src)})`;
  }

  function isWordPressImageGroupNode(node) {
    const identity = nodeIdentity(node);
    return /\b(wp-block-columns|wp-block-gallery|blocks-gallery-grid|gallery-columns-\d+)\b/i.test(identity);
  }

  function imageGroupMarkdown(node, context) {
    const groupImages = imageGroupSources(node, context);
    if (groupImages.length < 2) return "";
    const id = `blog-image-group-${context.imageGroups.length + 1}`;
    const placeholder = `xposter-blog-image-group:${id}`;
    const alt = imageGroupAlt(groupImages, context.imageGroups.length + 1);
    const fallbackMarkdown = groupImages.map((image) => imageMarkdownFromSource(image.url, image.alt)).join("\n\n");
    context.imageGroups.push({
      id,
      placeholder,
      alt,
      images: groupImages,
      fallbackMarkdown
    });
    context.images.push({
      url: placeholder,
      alt,
      grouped: true,
      count: groupImages.length,
      sources: groupImages.map((image) => image.url)
    });
    return imageMarkdownFromSource(placeholder, alt);
  }

  function imageGroupSources(node, context) {
    const seen = new Set();
    const images = [];
    for (const img of descendantElements(node, "img", context.options)) {
      const url = imageSource(img, context.baseUrl);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      images.push({
        url,
        alt: normalizeInlineText(attr(img, "alt") || attr(img, "title") || `image ${images.length + 1}`)
      });
    }
    return images;
  }

  function imageGroupAlt(images, index) {
    const labels = images.map((image) => image.alt).filter(Boolean).slice(0, 3);
    return labels.length ? labels.join(" / ") : `image group ${index}`;
  }

  function imageSource(node, baseUrl) {
    const candidates = [
      attr(node, "data-src"),
      attr(node, "data-original"),
      attr(node, "data-lazy-src"),
      attr(node, "data-url"),
      attr(node, "data-image"),
      attr(node, "src"),
      srcsetCandidate(attr(node, "data-srcset")),
      srcsetCandidate(attr(node, "srcset"))
    ].filter(Boolean);
    const source = candidates.find((item) => !looksPlaceholderImageSource(item)) || candidates[0] || "";
    return absoluteUrl(source, baseUrl);
  }

  function srcsetCandidate(value) {
    const raw = String(value || "").trim();
    if (!raw) return "";
    const candidates = raw.split(",").map((part) => part.trim().split(/\s+/)[0]).filter(Boolean);
    return candidates[candidates.length - 1] || "";
  }

  function looksPlaceholderImageSource(value) {
    const raw = String(value || "").trim();
    return !raw || raw === "#" || /^data:image\/(?:gif|png);base64,(?:R0lGODlhAQAB|iVBORw0KGgo)/i.test(raw);
  }

  function iframeMarkdown(node, context) {
    const src = absoluteUrl(attr(node, "src"), context.baseUrl);
    if (!src) return "";
    const statusUrl = statusUrlFromEmbed(src);
    if (statusUrl) return statusUrl;
    return `[Embedded content](${escapeMarkdownUrl(src)})`;
  }

  function statusUrlFromEmbed(value) {
    const raw = String(value || "");
    if (isStatusUrl(raw)) return raw;
    const id =
      raw.match(/[?&](?:id|tweet_id)=([0-9]{5,})/)?.[1] ||
      raw.match(/\/status\/([0-9]{5,})/)?.[1];
    return id ? `https://x.com/x/status/${id}` : "";
  }

  function isStatusUrl(value) {
    return /^https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/[A-Za-z0-9_]+\/status\/\d+/i.test(String(value || ""));
  }

  function listMarkdown(node, context, ordered) {
    const items = children(node).filter((child) => tagNameOf(child) === "li");
    return items
      .map((item, index) => {
        const prefix = ordered ? `${index + 1}. ` : "- ";
        const text = listItemMarkdown(item, context);
        if (!text) return "";
        const lines = text.split("\n");
        return `${prefix}${lines[0]}${lines.slice(1).map((line) => `\n  ${line}`).join("")}`;
      })
      .filter(Boolean)
      .join("\n");
  }

  function listItemMarkdown(item, context) {
    const inlineParts = [];
    const blocks = [];
    const flushInline = () => {
      const inline = normalizeInlineMarkdown(inlineParts.join(""));
      inlineParts.length = 0;
      if (inline) blocks.push(inline);
    };

    for (const child of children(item)) {
      if (isTextNode(child)) {
        inlineParts.push(nodeToInlineMarkdown(child, context));
        continue;
      }
      if (!isElementNode(child) || shouldDropElement(child, context.options)) continue;
      const tag = tagNameOf(child);
      if (tag === "br") {
        inlineParts.push(" ");
        continue;
      }
      if (tag === "ul" || tag === "ol") {
        flushInline();
        const nested = listMarkdown(child, context, tag === "ol");
        if (nested) blocks.push(nested);
        continue;
      }
      if (isInlineListChild(child)) {
        inlineParts.push(inlineishListChildMarkdown(child, context));
        continue;
      }
      const block = normalizeMarkdown(nodeToMarkdown(child, context));
      if (!block) continue;
      flushInline();
      blocks.push(block);
    }
    flushInline();
    return normalizeMarkdown(blocks.join("\n"));
  }

  function isInlineListChild(node) {
    const tag = tagNameOf(node);
    if (!tag) return false;
    if (!BLOCK_TAGS.has(tag)) return true;
    return ["p", "div", "span"].includes(tag) && !hasBlockChildren(node);
  }

  function inlineishListChildMarkdown(node, context) {
    const tag = tagNameOf(node);
    if (tag === "p" || tag === "div") return ` ${inlineChildrenToMarkdown(node, context)} `;
    if (tag === "span") return inlineChildrenToMarkdown(node, context);
    return nodeToInlineMarkdown(node, context);
  }

  function quoteMarkdown(text) {
    const normalized = normalizeMarkdown(text);
    if (!normalized) return "";
    return normalized.split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n");
  }

  function codeBlockMarkdown(node) {
    const codeNode = firstDescendant(node, "code");
    const code = textContent(codeNode || node).replace(/^\n+|\n+$/g, "");
    const language = languageFromCodeNode(codeNode);
    return `\`\`\`${language}\n${code}\n\`\`\``;
  }

  function languageFromCodeNode(node) {
    const className = attr(node, "class");
    const match = String(className || "").match(/(?:^|\s)language-([A-Za-z0-9_-]+)/);
    return match ? match[1] : "";
  }

  function inlineCodeMarkdown(value) {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    if (!text) return "";
    const fence = text.includes("`") ? "``" : "`";
    return `${fence}${text}${fence}`;
  }

  function tableMarkdown(node, context) {
    const rows = descendantElements(node, "tr", context.options)
      .map((row) => children(row).filter((cell) => ["th", "td"].includes(tagNameOf(cell))));
    const nonEmptyRows = rows.filter((row) => row.length);
    if (!nonEmptyRows.length) return "";
    const firstRowIsHeader = nonEmptyRows[0].some((cell) => tagNameOf(cell) === "th");
    const headerCells = firstRowIsHeader ? nonEmptyRows[0] : nonEmptyRows[0];
    const bodyRows = firstRowIsHeader ? nonEmptyRows.slice(1) : nonEmptyRows.slice(1);
    const columnCount = Math.max(1, ...nonEmptyRows.map((row) => row.length));
    const header = padCells(headerCells.map((cell) => tableCellMarkdown(cell, context)), columnCount, " ");
    const separator = Array.from({ length: columnCount }, () => "---");
    const body = bodyRows.map((row) => padCells(row.map((cell) => tableCellMarkdown(cell, context)), columnCount, ""));
    const markdownRows = [header, separator, ...body].map((row) => `| ${row.join(" | ")} |`);
    const markdown = markdownRows.join("\n");
    context.tables.push({ rows: nonEmptyRows.length, columns: columnCount, markdown });
    return markdown;
  }

  function tableCellMarkdown(cell, context) {
    return normalizeInlineMarkdown(inlineChildrenToMarkdown(cell, context))
      .replace(/\n+/g, "<br>")
      .replace(/\|/g, "\\|")
      .trim();
  }

  function padCells(cells, count, fallback) {
    const next = [...cells];
    while (next.length < count) next.push(fallback);
    return next.slice(0, count);
  }

  function buildFrontmatter({ title, cover }) {
    const lines = ["---"];
    if (title) lines.push(`title: ${frontmatterValue(title)}`);
    if (cover) lines.push(`cover: ${frontmatterValue(cover)}`);
    lines.push("---");
    return lines.length > 2 ? lines.join("\n") : "";
  }

  function frontmatterValue(value) {
    return String(value || "").replace(/\r?\n/g, " ").trim();
  }

  function shouldDropElement(node, options = {}) {
    if (!isElementNode(node)) return false;
    const tag = tagNameOf(node);
    if (DROP_TAGS.has(tag)) return true;
    if (options.removeBoilerplate === false) return false;
    const role = attr(node, "role").toLowerCase();
    if (["banner", "complementary", "contentinfo", "navigation", "search"].includes(role)) return true;
    return BOILERPLATE_WORD_RE.test(nodeIdentity(node));
  }

  function hasBlockChildren(node) {
    return children(node).some((child) => BLOCK_TAGS.has(tagNameOf(child)));
  }

  function descendantCount(node, tag, options) {
    return descendantElements(node, tag, options).length;
  }

  function descendantElements(node, tag, options = {}) {
    const target = String(tag || "").toLowerCase();
    const found = [];
    walk(node, (child) => {
      if (child !== node && tagNameOf(child) === target && !shouldDropElement(child, options)) found.push(child);
    });
    return found;
  }

  function firstDescendant(node, tag) {
    const target = String(tag || "").toLowerCase();
    let found = null;
    walk(node, (child) => {
      if (!found && child !== node && tagNameOf(child) === target) found = child;
    });
    return found;
  }

  function textContentClean(node, options = {}) {
    if (isTextNode(node)) return textValue(node);
    if (!isElementNode(node) && !isDocumentNode(node)) return "";
    if (shouldDropElement(node, options)) return "";
    return children(node).map((child) => textContentClean(child, options)).join(" ");
  }

  function textContent(node) {
    if (isTextNode(node)) return textValue(node);
    if (!node) return "";
    return children(node).map(textContent).join("");
  }

  function walk(node, visitor) {
    if (!node) return;
    visitor(node);
    for (const child of children(node)) walk(child, visitor);
  }

  function querySelectorFirst(root, selector) {
    return querySelectorAllGeneric(root, selector)[0] || null;
  }

  function querySelectorAllGeneric(root, selector) {
    if (!root || !selector) return [];
    if (typeof root.querySelectorAll === "function") {
      try {
        return Array.from(root.querySelectorAll(selector));
      } catch {}
    }
    const selectors = String(selector).split(",").map((item) => item.trim()).filter(Boolean);
    const results = [];
    walk(root, (node) => {
      if (!isElementNode(node)) return;
      if (selectors.some((item) => matchesSimpleSelector(node, item))) results.push(node);
    });
    return results;
  }

  function matchesSimpleSelector(node, selector) {
    const raw = String(selector || "").trim();
    if (!raw || /[\s>+~]/.test(raw)) return false;
    let rest = raw;
    const tagMatch = rest.match(/^[A-Za-z][A-Za-z0-9-]*/);
    if (tagMatch) {
      if (tagNameOf(node) !== tagMatch[0].toLowerCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    const idMatches = [...rest.matchAll(/#([A-Za-z0-9_-]+)/g)];
    if (idMatches.some((match) => attr(node, "id") !== match[1])) return false;
    const classMatches = [...rest.matchAll(/\.([A-Za-z0-9_-]+)/g)];
    const classNames = new Set(String(attr(node, "class") || "").split(/\s+/).filter(Boolean));
    if (classMatches.some((match) => !classNames.has(match[1]))) return false;
    const attrMatches = [...rest.matchAll(/\[([A-Za-z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]+)))?\]/g)];
    for (const match of attrMatches) {
      const actual = attr(node, match[1]);
      if (actual == null || actual === "") return false;
      const expected = match[2] ?? match[3] ?? match[4];
      if (expected != null && String(actual) !== String(expected).replace(/^["']|["']$/g, "")) return false;
    }
    return Boolean(tagMatch || idMatches.length || classMatches.length || attrMatches.length);
  }

  function isDocumentNode(node) {
    return node?.nodeType === 9 || node?.tagName === "#document";
  }

  function isElementNode(node) {
    return node?.nodeType === 1 || node?.type === "element";
  }

  function isTextNode(node) {
    return node?.nodeType === 3 || node?.type === "text";
  }

  function tagNameOf(node) {
    if (!node) return "";
    return String(node.localName || node.tagName || "").toLowerCase();
  }

  function children(node) {
    if (!node) return [];
    if (node.childNodes) return Array.from(node.childNodes);
    return node.children || [];
  }

  function attr(node, name) {
    if (!node || !name) return "";
    if (typeof node.getAttribute === "function") return node.getAttribute(name) || "";
    return node.attrs?.[String(name).toLowerCase()] || "";
  }

  function nodeIdentity(node) {
    return [tagNameOf(node), attr(node, "id"), attr(node, "class"), attr(node, "aria-label")]
      .filter(Boolean)
      .join(" ");
  }

  function textValue(node) {
    return node?.nodeValue ?? node?.value ?? "";
  }

  function cleanTitle(value) {
    return decodeEntities(String(value || ""))
      .replace(/\s+/g, " ")
      .trim();
  }

  function normalizeMarkdown(value) {
    return String(value || "")
      .replace(/\r\n/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function joinMarkdownBlocks(blocks) {
    return normalizeMarkdown((blocks || []).map(normalizeMarkdown).filter(Boolean).join("\n\n"));
  }

  function normalizeInlineText(value) {
    return decodeEntities(String(value || "")).replace(/\s+/g, " ");
  }

  function normalizeInlineMarkdown(value) {
    return String(value || "")
      .replace(/[ \t]*\n[ \t]*/g, "\n")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\s+([,.;:!?，。；：！？、（）【】《》])/g, "$1")
      .replace(/([（【《])\s+/g, "$1")
      .trim();
  }

  function normalizeComparisonText(value) {
    return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
  }

  function normalizeUrlLikeText(value) {
    return String(value || "").replace(/\\([[\]()])/g, "$1").trim();
  }

  function escapeInlineMarkdown(value) {
    return String(value || "").replace(/([\\`*_{}\[\]])/g, "\\$1");
  }

  function escapeLinkText(value) {
    return String(value || "").replace(/\\/g, "\\\\").replace(/\]/g, "\\]");
  }

  function escapeImageAlt(value) {
    return String(value || "image").replace(/\\/g, "\\\\").replace(/\]/g, "\\]");
  }

  function escapeMarkdownUrl(value) {
    return String(value || "").replace(/\s/g, "%20").replace(/\)/g, "%29");
  }

  function absoluteUrl(value, baseUrl = "") {
    const raw = String(value || "").trim();
    if (!raw) return "";
    if (/^(data:|mailto:|tel:)/i.test(raw)) return raw;
    try {
      return new URL(raw, baseUrl || undefined).href;
    } catch {
      return raw;
    }
  }

  function decodeEntities(value) {
    const text = String(value || "");
    if (!text.includes("&")) return text;
    return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity) => {
      const lower = String(entity || "").toLowerCase();
      if (lower.startsWith("#x")) return String.fromCodePoint(Number.parseInt(lower.slice(2), 16) || 0);
      if (lower.startsWith("#")) return String.fromCodePoint(Number.parseInt(lower.slice(1), 10) || 0);
      return (
        {
          amp: "&",
          apos: "'",
          gt: ">",
          lt: "<",
          nbsp: " ",
          quot: "\""
        }[lower] || match
      );
    });
  }

  const api = {
    DEFAULT_ARTICLE_SELECTORS: [...DEFAULT_ARTICLE_SELECTORS],
    convertBlogHtmlToMarkdown,
    normalizeOptions
  };

  if (typeof window !== "undefined") {
    window.xPosterBlogImport = api;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})();

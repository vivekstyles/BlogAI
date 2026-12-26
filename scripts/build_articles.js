/**
 * scripts/build_articles.js - First-party article compiler
 *
 * Reads Markdown articles with YAML frontmatter from content/articles/,
 * validates their metadata, renders the body to HTML (heading anchors,
 * table of contents, KaTeX math, safe external links, lazy images, scrollable tables),
 * links each article to related articles and related directory blogs, and
 * writes the article index to src/data/articles.json and each article body to
 * src/data/article-content/<slug>.json. Bodies are kept out of the index so the
 * main client bundle does not download every article on every page.
 *
 * Drafts are validated but never written to the output, so they cannot
 * reach the client bundle, prerendered pages, or the sitemap.
 *
 * Files whose name starts with "_" (e.g. _template.md) are ignored.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { Marked } from 'marked';
import { parse as parseYaml } from 'yaml';
import katex from 'katex';
import { slugify } from '../src/utils/slugify.js';
import { SITE_URL, TITLE_MAX_LENGTH } from '../src/utils/seo.js';

const __filename = fileURLToPath(import.meta.url);
const ROOT_DIR = path.resolve(path.dirname(__filename), '..');
const ARTICLES_DIR = path.join(ROOT_DIR, 'content', 'articles');
const OUTPUT_PATH = path.join(ROOT_DIR, 'src', 'data', 'articles.json');
const CONTENT_DIR = path.join(ROOT_DIR, 'src', 'data', 'article-content');
const CATEGORIES_PATH = path.join(ROOT_DIR, 'src', 'data', 'categories.json');
const BLOGS_PATH = path.join(ROOT_DIR, 'src', 'data', 'blogs.json');

export { SITE_URL };
const AUTHOR_TYPES = ['Person', 'Organization'];
const STATUSES = ['draft', 'published'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const WORDS_PER_MINUTE = 220;
const RELATED_LIMIT = 3;

/**
 * Splits a Markdown file into its YAML frontmatter and body.
 * @param {string} source
 * @returns {{ data: Object, body: string }}
 */
export function parseFrontmatter(source) {
  const match = /^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(source);
  if (!match) {
    throw new Error('missing YAML frontmatter block (--- ... ---) at the top of the file');
  }
  const data = parseYaml(match[1]) || {};
  if (typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('frontmatter must be a YAML mapping');
  }
  return { data, body: match[2] };
}

function toDateString(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return value == null ? '' : String(value).trim();
}

function toList(value) {
  if (value == null || value === '') return [];
  return (Array.isArray(value) ? value : [value]).map((v) => String(v).trim()).filter(Boolean);
}

function escapeAttr(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function stripTags(html) {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function renderMath(tex, displayMode) {
  // throwOnError makes invalid LaTeX fail the build instead of shipping broken math
  return katex.renderToString(tex, { displayMode, throwOnError: true, output: 'htmlAndMathml' });
}

/**
 * Marked extension for KaTeX math: `$$...$$` on its own lines (display) and
 * `$...$` inline. Write a literal dollar sign as `\$`.
 */
const mathExtension = {
  extensions: [
    {
      name: 'blockMath',
      level: 'block',
      start(src) {
        const match = /(^|\n)\$\$/.exec(src);
        return match ? match.index + match[1].length : undefined;
      },
      tokenizer(src) {
        const match = /^\$\$([\s\S]+?)\$\$[ \t]*(?:\n+|$)/.exec(src);
        if (match) return { type: 'blockMath', raw: match[0], text: match[1].trim() };
        return undefined;
      },
      renderer(token) {
        return `${renderMath(token.text, true)}\n`;
      },
    },
    {
      name: 'inlineMath',
      level: 'inline',
      start(src) {
        const match = /(?<!\\)\$/.exec(src);
        return match ? match.index : undefined;
      },
      tokenizer(src) {
        // Display math written inside a paragraph
        const display = /^\$\$([\s\S]+?)\$\$/.exec(src);
        if (display) {
          return { type: 'inlineMath', raw: display[0], text: display[1].trim(), displayMode: true };
        }
        // No space just inside the delimiters, and not followed by a digit (so "$5 and $10" is not math)
        const inline = /^\$(?![\s$])((?:\\.|[^\\$\n])+?)(?<!\s)\$(?!\d)/.exec(src);
        if (inline) return { type: 'inlineMath', raw: inline[0], text: inline[1], displayMode: false };
        return undefined;
      },
      renderer(token) {
        return renderMath(token.text, token.displayMode);
      },
    },
  ],
};

// Heading text for the table of contents: LaTeX source for math, tags stripped otherwise
function plainText(tokens) {
  return tokens
    .map((t) => {
      if (t.type === 'inlineMath') return t.text;
      if (t.tokens) return plainText(t.tokens);
      return stripTags(t.text ?? t.raw ?? '');
    })
    .join('')
    .trim();
}

/**
 * Renders article Markdown to HTML and collects its headings.
 * @param {string} markdown
 * @param {{ tocDepth?: number }} [options] deepest heading level listed in the table of contents
 * @returns {{ html: string, headings: Array<{ id: string, text: string, level: number }> }}
 */
export function renderMarkdown(markdown, { tocDepth = 3 } = {}) {
  const headings = [];
  const usedIds = new Map();
  const marked = new Marked({ gfm: true });

  marked.use(mathExtension);
  marked.use({
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        const text = plainText(tokens);
        const base = slugify(text) || 'section';
        const seen = usedIds.get(base) || 0;
        usedIds.set(base, seen + 1);
        const id = seen === 0 ? base : `${base}-${seen}`;
        // The page title is the only h1; shift body headings down one level if authors use "#"
        const level = Math.min(Math.max(depth, 2), 6);
        if (level <= tocDepth) headings.push({ id, text, level });
        return `<h${level} id="${id}">${inner}</h${level}>\n`;
      },
      link({ href, title, tokens }) {
        const inner = this.parser.parseInline(tokens);
        const titleAttr = title ? ` title="${escapeAttr(title)}"` : '';
        const isExternal = /^https?:\/\//i.test(href) && !href.startsWith(SITE_URL);
        const externalAttrs = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
        return `<a href="${escapeAttr(href)}"${titleAttr}${externalAttrs}>${inner}</a>`;
      },
      image({ href, title, text }) {
        const titleAttr = title ? ` title="${escapeAttr(title)}"` : '';
        return `<img src="${escapeAttr(href)}" alt="${escapeAttr(text)}"${titleAttr} loading="lazy" decoding="async" />`;
      },
    },
  });

  let html = marked.parse(markdown);
  // Wide tables scroll inside their own container instead of overflowing the page
  html = html
    .replace(/<table>/g, '<div class="article-table-wrap" tabindex="0"><table>')
    .replace(/<\/table>/g, '</table></div>');

  return { html, headings };
}

function countWords(markdown) {
  const text = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\$\$[\s\S]+?\$\$/g, ' ')
    .replace(/(?<!\\)\$[^$\n]+?\$/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`|~-]/g, ' ');
  return text.split(/\s+/).filter(Boolean).length;
}

/**
 * Validates frontmatter and compiles one article.
 * @returns {{ article: Object|null, errors: string[] }}
 */
export function compileArticle({ fileName, source, categories }) {
  const errors = [];
  let parsed;
  try {
    parsed = parseFrontmatter(source);
  } catch (err) {
    return { article: null, errors: [`${fileName}: ${err.message}`] };
  }
  const { data, body } = parsed;
  const fail = (msg) => errors.push(`${fileName}: ${msg}`);

  const status = String(data.status || 'draft').trim().toLowerCase();
  if (!STATUSES.includes(status)) fail(`status must be one of ${STATUSES.join(', ')} (got "${data.status}")`);

  const title = String(data.title || '').trim();
  if (!title) fail('title is required');

  const seoTitle = String(data.seoTitle || '').trim();
  if (seoTitle.length > TITLE_MAX_LENGTH) fail(`seoTitle must be ${TITLE_MAX_LENGTH} characters or fewer`);

  const slug = slugify(String(data.slug || path.basename(fileName, path.extname(fileName))));
  if (!slug) fail('could not derive a slug from the slug field or file name');

  const description = String(data.description || '').trim();
  if (!description) fail('description is required (used for the meta description)');

  const author = String(data.author || '').trim();
  if (!author) fail('author is required');

  const authorType = String(data.authorType || 'Person').trim();
  if (!AUTHOR_TYPES.includes(authorType)) fail(`authorType must be one of ${AUTHOR_TYPES.join(', ')}`);

  const publishedAt = toDateString(data.publishedAt);
  if (!DATE_RE.test(publishedAt)) fail('publishedAt is required as YYYY-MM-DD');

  const updatedAt = toDateString(data.updatedAt) || publishedAt;
  if (data.updatedAt != null && !DATE_RE.test(updatedAt)) fail('updatedAt must be YYYY-MM-DD');
  if (DATE_RE.test(publishedAt) && DATE_RE.test(updatedAt) && updatedAt < publishedAt) {
    fail('updatedAt cannot be earlier than publishedAt');
  }

  const categoryNames = toList(data.categories ?? data.category);
  if (categoryNames.length === 0) fail('at least one category is required');
  const articleCategories = [];
  for (const name of categoryNames) {
    const match = categories.find(
      (c) => c.name.toLowerCase() === name.toLowerCase() || c.slug === slugify(name)
    );
    if (!match) {
      fail(`unknown category "${name}" (known: ${categories.map((c) => c.name).join(', ')})`);
    } else if (!articleCategories.some((c) => c.slug === match.slug)) {
      articleCategories.push({ name: match.name, slug: match.slug });
    }
  }

  const articleTags = [];
  for (const tagName of toList(data.tags)) {
    const tag = { name: tagName.toLowerCase(), slug: slugify(tagName) };
    if (tag.slug && !articleTags.some((t) => t.slug === tag.slug)) articleTags.push(tag);
  }

  let image = data.image ? String(data.image).trim() : '';
  let imageAlt = data.imageAlt ? String(data.imageAlt).trim() : '';
  if (image && !imageAlt) fail('imageAlt is required when image is set');
  if (!image) {
    const defaultOgRel = `/images/articles/${slug}/og.png`;
    if (fs.existsSync(path.join(ROOT_DIR, 'public', 'images', 'articles', slug, 'og.png'))) {
      image = defaultOgRel;
      imageAlt = `${title} — ${articleCategories[0]?.name || 'BlogAI'} guide`;
    }
  }

  const canonicalUrl = data.canonical
    ? String(data.canonical).trim()
    : `${SITE_URL}/articles/${slug}`;
  if (!/^https:\/\//.test(canonicalUrl)) fail('canonical must be an absolute https:// URL');

  if (!body.trim()) fail('article body is empty');

  const tocDepth = data.tocDepth == null ? 3 : Number(data.tocDepth);
  if (![2, 3].includes(tocDepth)) fail('tocDepth must be 2 or 3');

  if (errors.length > 0) return { article: null, errors };

  let rendered;
  try {
    rendered = renderMarkdown(body, { tocDepth });
  } catch (err) {
    return { article: null, errors: [`${fileName}: could not render content: ${err.message}`] };
  }
  const { html, headings } = rendered;
  const wordCount = countWords(body);
  // Site-hosted figures in the body: listed in BlogPosting.image and the image sitemap
  const contentImages = [...new Set([...html.matchAll(/<img\s[^>]*src="(\/[^"]+)"/g)].map((m) => m[1]))];
  const showToc = typeof data.toc === 'boolean' ? data.toc : headings.length >= 3;

  // Extract FAQs if present under ## FAQ or ## Frequently asked questions
  const faqMatch = /\n##\s+(?:FAQ|Frequently Asked Questions)[\r\n]+([\s\S]*?)(?=\n##\s|$)/i.exec('\n' + body);
  const faqs = [];
  if (faqMatch) {
    const section = '\n' + faqMatch[1].trim() + '\n';
    const qaRegex = /\n###\s+([^\n]+)[\r\n]+([\s\S]*?)(?=\n###|\n##|$)/g;
    let m;
    while ((m = qaRegex.exec(section)) !== null) {
      const question = m[1].trim();
      const answer = m[2]
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/[*_`#]/g, '')
        .replace(/\r?\n+/g, ' ')
        .trim();
      if (question && answer) faqs.push({ question, answer });
    }
  }

  return {
    errors,
    article: {
      slug,
      title,
      seoTitle,
      description,
      author,
      authorType,
      publishedAt,
      updatedAt,
      status,
      categories: articleCategories,
      tags: articleTags,
      image,
      imageAlt,
      contentImages,
      canonicalUrl,
      isCanonicalLocal: canonicalUrl === `${SITE_URL}/articles/${slug}`,
      wordCount,
      readingTimeMinutes: Math.max(1, Math.round(wordCount / WORDS_PER_MINUTE)),
      showToc,
      toc: headings,
      faqs,
      html,
    },
  };
}

function overlap(a, b) {
  const set = new Set(b);
  return a.filter((x) => set.has(x)).length;
}

/**
 * Adds related article slugs and related directory blog slugs to each article.
 */
export function linkRelated(articles, blogs) {
  return articles.map((article) => {
    const catSlugs = article.categories.map((c) => c.slug);
    const tagSlugs = article.tags.map((t) => t.slug);

    const relatedArticles = articles
      .filter((other) => other.slug !== article.slug)
      .map((other) => ({
        slug: other.slug,
        publishedAt: other.publishedAt,
        score:
          3 * overlap(catSlugs, other.categories.map((c) => c.slug)) +
          2 * overlap(tagSlugs, other.tags.map((t) => t.slug)),
      }))
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score || b.publishedAt.localeCompare(a.publishedAt) || a.slug.localeCompare(b.slug))
      .slice(0, RELATED_LIMIT)
      .map((r) => r.slug);

    const relatedBlogs = blogs
      .map((blog) => ({
        slug: blog.slug,
        score:
          2 * overlap(tagSlugs, (blog.tags || []).map((t) => slugify(t))) +
          (catSlugs.includes(blog.categorySlug) ? 1 : 0),
      }))
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score || a.slug.localeCompare(b.slug))
      .slice(0, RELATED_LIMIT)
      .map((r) => r.slug);

    return { ...article, relatedArticles, relatedBlogs };
  });
}

/**
 * Compiles every article file in a directory.
 * @returns {{ published: Object[], drafts: string[], errors: string[] }}
 */
export function buildArticles({ articlesDir, categories, blogs }) {
  const errors = [];
  const compiled = [];
  const drafts = [];

  const files = fs.existsSync(articlesDir)
    ? fs.readdirSync(articlesDir).filter((f) => f.endsWith('.md') && !f.startsWith('_')).sort()
    : [];

  for (const fileName of files) {
    const source = fs.readFileSync(path.join(articlesDir, fileName), 'utf-8');
    const result = compileArticle({ fileName, source, categories });
    errors.push(...result.errors);
    if (!result.article) continue;
    if (compiled.some((a) => a.slug === result.article.slug)) {
      errors.push(`${fileName}: duplicate slug "${result.article.slug}"`);
      continue;
    }
    compiled.push(result.article);
  }

  const published = [];
  for (const article of compiled) {
    if (article.status === 'published') published.push(article);
    else drafts.push(article.slug);
  }

  published.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || a.slug.localeCompare(b.slug));

  return { published: linkRelated(published, blogs), drafts, errors };
}

function main() {
  const categories = JSON.parse(fs.readFileSync(CATEGORIES_PATH, 'utf-8'));
  const blogs = JSON.parse(fs.readFileSync(BLOGS_PATH, 'utf-8'));
  const { published, drafts, errors } = buildArticles({ articlesDir: ARTICLES_DIR, categories, blogs });

  if (errors.length > 0) {
    console.error(`[ERROR] Article build failed with ${errors.length} issue(s):`);
    for (const err of errors) console.error(`  * ${err}`);
    process.exit(1);
  }

  // The index ships in the entry bundle, so the TOC travels with the body chunk instead
  const index = published.map(({ html, toc, ...meta }) => meta);
  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(index, null, 2)}\n`, 'utf-8');

  // Rewrite the body files from scratch so unpublished or renamed articles leave nothing behind
  fs.rmSync(CONTENT_DIR, { recursive: true, force: true });
  fs.mkdirSync(CONTENT_DIR, { recursive: true });
  for (const article of published) {
    fs.writeFileSync(
      path.join(CONTENT_DIR, `${article.slug}.json`),
      `${JSON.stringify({ html: article.html, toc: article.toc })}\n`,
      'utf-8'
    );
  }
  console.log(
    `[Articles] Compiled ${published.length} published article(s) to src/data/articles.json` +
      (drafts.length ? `; skipped ${drafts.length} draft(s): ${drafts.join(', ')}` : '')
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}

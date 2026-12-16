/**
 * scripts/prerender.js - Static Site Generation & Prerendering for Vite + React
 * Injects route-specific SEO titles, meta descriptions, canonical URLs,
 * Open Graph, Twitter cards, JSON-LD structured data, and crawlable semantic HTML into dist/.
 * Also generates the sitemap index (sitemap.xml) and one sitemap per site section.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { buildArticleSchema, buildArticleBreadcrumbSchema, buildFaqSchema } from '../src/utils/articleSchema.js';
import { formatDate } from '../src/utils/formatDate.js';
import { slugify } from '../src/utils/slugify.js';
import {
  SITE_URL,
  DEFAULT_OG_IMAGE,
  formatPageTitle,
  buildTagMeta,
  buildCategoryTitle,
  buildBlogMeta,
  buildAuthorSchema,
  buildBreadcrumbSchema,
  buildHomeSchema,
  INDEXABLE_ROBOTS,
  SITEMAP_SECTIONS,
} from '../src/utils/seo.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const TEMPLATE_PATH = path.join(DIST_DIR, 'index.html');
const MANIFEST_PATH = path.join(DIST_DIR, '.vite', 'manifest.json');

// Lazy page module rendered for each route prefix (see src/app/router.jsx)
const ROUTE_PAGE_MODULES = [
  ['/articles/', 'src/pages/ArticleDetails.jsx'],
  ['/articles', 'src/pages/Articles.jsx'],
  ['/directory', 'src/pages/Directory.jsx'],
  ['/category/', 'src/pages/Category.jsx'],
  ['/tag/', 'src/pages/TagPage.jsx'],
  ['/blog/', 'src/pages/BlogDetails.jsx'],
  ['/submit', 'src/pages/SubmitBlog.jsx'],
  ['/about', 'src/pages/About.jsx'],
  ['/guidelines', 'src/pages/Guidelines.jsx'],
  ['/privacy', 'src/pages/Privacy.jsx'],
  ['/404', 'src/pages/NotFound.jsx'],
];

/**
 * Builds <link> tags that fetch a route's lazy chunks (and their CSS) in parallel with the
 * entry bundle, instead of only after it has run. Article routes also preload their body chunk.
 */
function buildRoutePreloads(manifest, routePath) {
  if (!manifest) return '';
  const route = ROUTE_PAGE_MODULES.find(([prefix]) =>
    prefix.endsWith('/') ? routePath.startsWith(prefix) : routePath === prefix
  );
  if (!route) return '';
  const roots = [route[1]];
  if (route[0] === '/articles/') roots.push(`src/data/article-content/${routePath.slice(route[0].length)}.json`);

  const scripts = new Set();
  const styles = new Set();
  const visit = (key) => {
    const chunk = manifest[key];
    if (!chunk || chunk.isEntry || scripts.has(chunk.file)) return;
    scripts.add(chunk.file);
    (chunk.css || []).forEach((css) => styles.add(css));
    (chunk.imports || []).forEach(visit);
  };
  roots.forEach(visit);

  return [
    // preload, not stylesheet: the CSS must not block first paint of the prerendered HTML.
    // Vite attaches the stylesheet itself when the chunk loads, now from cache.
    ...[...styles].map((f) => `    <link rel="preload" as="style" crossorigin href="/${f}">`),
    ...[...scripts].map((f) => `    <link rel="modulepreload" crossorigin href="/${f}">`),
  ].join('\n');
}

function escapeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function escapeJsonLd(obj) {
  return JSON.stringify(obj, null, 2)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

function buildHtml({
  template,
  title,
  description,
  canonicalUrl,
  robots = INDEXABLE_ROBOTS,
  jsonLd = null,
  bodyContent = '',
  ogType = 'website',
  image = '',
  extraMeta = [],
}) {
  let html = template;
  title = formatPageTitle(title);

  // Replace Title
  html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(title)}</title>`);

  // Replace Description
  html = html.replace(
    /<meta\s+name=["']description["']\s+content=["'][\s\S]*?["']\s*\/?>/i,
    `<meta name="description" content="${escapeHtml(description)}" />`
  );

  // Replace Canonical Link. Pages without a URL of their own (404.html) get no canonical or og:url
  const canonicalPattern = /\s*<link\s+rel=["']canonical["']\s+href=["'][\s\S]*?["']\s*\/?>/i;
  html = canonicalUrl
    ? html.replace(canonicalPattern, `\n    <link rel="canonical" href="${escapeHtml(canonicalUrl)}" />`)
    : html.replace(canonicalPattern, '');

  // Replace Open Graph tags
  html = html.replace(
    /<meta\s+property=["']og:title["']\s+content=["'][\s\S]*?["']\s*\/?>/i,
    `<meta property="og:title" content="${escapeHtml(title)}" />`
  );
  html = html.replace(
    /<meta\s+property=["']og:description["']\s+content=["'][\s\S]*?["']\s*\/?>/i,
    `<meta property="og:description" content="${escapeHtml(description)}" />`
  );
  const ogUrlPattern = /\s*<meta\s+property=["']og:url["']\s+content=["'][\s\S]*?["']\s*\/?>/i;
  html = canonicalUrl
    ? html.replace(ogUrlPattern, `\n    <meta property="og:url" content="${escapeHtml(canonicalUrl)}" />`)
    : html.replace(ogUrlPattern, '');

  html = html.replace(
    /<meta\s+property=["']og:type["']\s+content=["'][\s\S]*?["']\s*\/?>/i,
    `<meta property="og:type" content="${escapeHtml(ogType)}" />`
  );

  // Social image: replace the shell's tags in place so each page has exactly one of each
  const ogImage = image || DEFAULT_OG_IMAGE;
  const imageUrl = ogImage.startsWith('http') ? ogImage : `${SITE_URL}${ogImage}`;
  html = html.replace(
    /<meta\s+property=["']og:image["']\s+content=["'][\s\S]*?["']\s*\/?>/i,
    `<meta property="og:image" content="${escapeHtml(imageUrl)}" />`
  );
  html = html.replace(
    /<meta\s+name=["']twitter:image["']\s+content=["'][\s\S]*?["']\s*\/?>/i,
    `<meta name="twitter:image" content="${escapeHtml(imageUrl)}" />`
  );

  // Article metadata
  const metaTags = extraMeta
    .filter((m) => m.content)
    .map((m) =>
      m.property
        ? `  <meta property="${escapeHtml(m.property)}" content="${escapeHtml(m.content)}" />`
        : `  <meta name="${escapeHtml(m.name)}" content="${escapeHtml(m.content)}" />`
    );
  if (metaTags.length > 0) {
    html = html.replace('</head>', `${metaTags.join('\n')}\n</head>`);
  }

  // Replace Twitter tags: the default image is the square logo, which only suits the small card
  html = html.replace(
    /<meta\s+name=["']twitter:card["']\s+content=["'][\s\S]*?["']\s*\/?>/i,
    `<meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}" />`
  );
  html = html.replace(
    /<meta\s+name=["']twitter:title["']\s+content=["'][\s\S]*?["']\s*\/?>/i,
    `<meta name="twitter:title" content="${escapeHtml(title)}" />`
  );
  html = html.replace(
    /<meta\s+name=["']twitter:description["']\s+content=["'][\s\S]*?["']\s*\/?>/i,
    `<meta name="twitter:description" content="${escapeHtml(description)}" />`
  );

  // Inject or update Robots meta
  if (robots) {
    if (html.includes('<meta name="robots"')) {
      html = html.replace(
        /<meta\s+name=["']robots["']\s+content=["'][\s\S]*?["']\s*\/?>/i,
        `<meta name="robots" content="${escapeHtml(robots)}" />`
      );
    } else {
      html = html.replace('</head>', `  <meta name="robots" content="${escapeHtml(robots)}" />\n</head>`);
    }
  }

  // Inject JSON-LD structured data
  if (jsonLd) {
    const schemas = Array.isArray(jsonLd) ? jsonLd : [jsonLd];
    const jsonLdScripts = schemas
      .map((schema) => `  <script type="application/ld+json">\n${escapeJsonLd(schema)}\n  </script>\n`)
      .join('');
    html = html.replace('</head>', `${jsonLdScripts}</head>`);
  }

  // Inject Pre-rendered semantic HTML body inside #root
  if (bodyContent) {
    html = html.replace('<div id="root"></div>', `<div id="root">${bodyContent}</div>`);
  }

  return html;
}

async function runPrerender() {
  if (!fs.existsSync(TEMPLATE_PATH)) {
    console.error(`[ERROR] Template not found at ${TEMPLATE_PATH}. Run 'vite build' first.`);
    process.exit(1);
  }

  const template = fs.readFileSync(TEMPLATE_PATH, 'utf-8');
  const manifest = fs.existsSync(MANIFEST_PATH) ? JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8')) : null;
  if (!manifest) console.warn('[WARN] No Vite manifest found; routes will not preload their lazy chunks.');

  // Load data
  const blogs = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src', 'data', 'blogs.json'), 'utf-8'));
  const categories = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src', 'data', 'categories.json'), 'utf-8'));
  const tags = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src', 'data', 'tags.json'), 'utf-8'));
  const blogArticlesPath = path.join(ROOT_DIR, 'src', 'data', 'blog_articles.json');
  const blogArticles = fs.existsSync(blogArticlesPath) ? JSON.parse(fs.readFileSync(blogArticlesPath, 'utf-8')) : {};
  // Published articles only: drafts are never written to articles.json
  const articlesPath = path.join(ROOT_DIR, 'src', 'data', 'articles.json');
  const articles = fs.existsSync(articlesPath) ? JSON.parse(fs.readFileSync(articlesPath, 'utf-8')) : [];
  const articleContent = (slug) =>
    JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src', 'data', 'article-content', `${slug}.json`), 'utf-8'));

  const articleCardHtml = (a) => `
              <article class="article-card">
                <span class="article-kind-label">Original article</span>
                <h3><a href="/articles/${a.slug}">${escapeHtml(a.title)}</a></h3>
                <p>${escapeHtml(a.description)}</p>
                <p><time datetime="${a.publishedAt}">${formatDate(a.publishedAt)}</time> · ${a.readingTimeMinutes} min read</p>
              </article>`;

  // lastmod is only emitted where a real content date exists; build dates would make it meaningless
  const sitemapUrls = [];
  const latestArticleDate = articles.reduce((max, a) => (a.updatedAt > max ? a.updatedAt : max), '');

  function writeRouteFile(routePath, htmlContent) {
    const preloads = buildRoutePreloads(manifest, routePath);
    if (preloads) htmlContent = htmlContent.replace('</head>', `${preloads}\n  </head>`);

    let targetDir;
    let targetFile;

    if (routePath === '/' || routePath === '') {
      targetDir = DIST_DIR;
      targetFile = path.join(DIST_DIR, 'index.html');
    } else if (routePath === '/404' || routePath === '404') {
      targetDir = DIST_DIR;
      targetFile = path.join(DIST_DIR, '404.html');
    } else {
      const cleanPath = routePath.replace(/^\/+|\/+$/g, '');
      targetDir = path.join(DIST_DIR, cleanPath);
      targetFile = path.join(targetDir, 'index.html');
      // Static hosts such as GitHub Pages answer /route with a 301 to /route/ when only
      // route/index.html exists. route.html lets the canonical slashless URL return 200 directly;
      // route/index.html still serves the trailing-slash variant, which canonicalizes back.
      fs.mkdirSync(path.dirname(path.join(DIST_DIR, `${cleanPath}.html`)), { recursive: true });
      fs.writeFileSync(path.join(DIST_DIR, `${cleanPath}.html`), htmlContent, 'utf-8');
    }

    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(targetFile, htmlContent, 'utf-8');
  }

  console.log('[Prerender] Starting static HTML generation for all routes...');

  const featuredBlogs = [];
  const seenFeaturedCategories = new Set();
  for (const b of blogs) {
    if (!seenFeaturedCategories.has(b.category) && b.description) {
      featuredBlogs.push(b);
      seenFeaturedCategories.add(b.category);
    }
    if (featuredBlogs.length >= 6) break;
  }

  // 1. Home Page (/)
  const homeBody = `
    <header class="site-header">
      <div class="container header-container">
        <a href="/" class="site-logo">
          <span class="logo-title">BlogAI</span>
          <span class="logo-tag">Directory</span>
        </a>
        <nav aria-label="Main navigation">
          <a href="/articles">Articles</a>
          <a href="/directory">Blog Directory</a>
          <a href="/submit">Submit a Blog</a>
        </nav>
      </div>
    </header>
    <main id="main-content">
      <section class="hero-section">
        <div class="container">
          <h1 class="hero-title">Discover Great Technical &amp; Scientific Blogs</h1>
          <p class="hero-subtitle">Read original articles published here, and explore a community-curated directory of ${blogs.length} independent blogs across AI, programming, engineering, mathematics, physics, science, automotive technology, nutrition, and personal finance.</p>
          <a href="/articles">Read Articles</a>
          <a href="/directory">Browse Blog Directory</a>
        </div>
      </section>
      ${articles.length > 0 ? `
      <section class="home-articles-section">
        <div class="container">
          <h2 class="section-title">Latest Articles</h2>
          <div class="article-grid">${articles.slice(0, 6).map(articleCardHtml).join('')}
          </div>
          <a href="/articles">All articles</a>
        </div>
      </section>` : ''}
      <section class="categories-section">
        <div class="container">
          <h2 class="section-title">Browse by Category</h2>
          <div class="category-grid">
            ${categories.map(c => `
              <div class="category-card">
                <h3><a href="/category/${c.slug}">${escapeHtml(c.name)}</a></h3>
                <p>${escapeHtml(c.description)}</p>
                <span>${c.count} Blogs</span>
              </div>
            `).join('')}
          </div>
        </div>
      </section>
      ${featuredBlogs.length > 0 ? `
      <section class="featured-section">
        <div class="container">
          <h2 class="section-title">From the Blog Directory</h2>
          <div class="featured-grid">
            ${featuredBlogs.map(b => `
              <article class="blog-card">
                <h3><a href="/blog/${b.slug}">${escapeHtml(b.title)}</a></h3>
                <p>${escapeHtml(b.description || '')}</p>
                <a href="/category/${b.categorySlug}">${escapeHtml(b.category)}</a>
              </article>
            `).join('')}
          </div>
          <a href="/directory">Full directory</a>
        </div>
      </section>` : ''}
    </main>
  `;

  const homeHtml = buildHtml({
    template,
    title: 'Technical Articles & Curated Blog Directory',
    description: `Read original articles and discover ${blogs.length}+ curated blogs on AI, programming, engineering, math, physics, science, automotive tech, nutrition, and finance.`,
    canonicalUrl: `${SITE_URL}/`,
    jsonLd: buildHomeSchema(),
    bodyContent: homeBody,
  });
  writeRouteFile('/', homeHtml);
  sitemapUrls.push({ section: 'pages', loc: `${SITE_URL}/`, lastmod: latestArticleDate });

  // 1b. Community blog directory (/directory)
  const directoryBody = `
    <main id="main-content">
      <div class="container">
        <nav aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li>Blog Directory</li></ol></nav>
        <h1>Community Blog Directory</h1>
        <p>Independent blogs curated by the community. Every listing links to the original website. For writing published here, see our <a href="/articles">articles</a>.</p>
        <div class="blog-grid">
          ${blogs.map(b => `
            <article class="blog-card">
              <span class="blog-kind-label">External blog</span>
              <h3><a href="${escapeHtml(b.address)}" target="_blank" rel="noopener noreferrer">${escapeHtml(b.title)}</a></h3>
              <p>${escapeHtml(b.description || `Curated ${b.category} publication.`)}</p>
              <a href="/blog/${b.slug}">Details</a>
              <a href="/category/${b.categorySlug}">${escapeHtml(b.category)}</a>
            </article>
          `).join('')}
        </div>
      </div>
    </main>
  `;
  writeRouteFile('/directory', buildHtml({
    template,
    title: 'Community Blog Directory',
    description: `Search and filter ${blogs.length} curated independent blogs on AI, programming, engineering, math, physics, science, automotive tech, nutrition, and finance.`,
    canonicalUrl: `${SITE_URL}/directory`,
    jsonLd: [{
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: 'Community Blog Directory',
      url: `${SITE_URL}/directory`,
      numberOfItems: blogs.length,
    }, buildBreadcrumbSchema([{ label: 'Blog Directory' }], '/directory')],
    bodyContent: directoryBody,
  }));
  sitemapUrls.push({ section: 'pages', loc: `${SITE_URL}/directory` });

  // 1c. Articles listing (/articles)
  const articlesBody = `
    <main id="main-content">
      <div class="container">
        <nav aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li>Articles</li></ol></nav>
        <h1>Articles</h1>
        <p>Original writing published here on BlogAI. Looking for external blogs instead? Browse the <a href="/directory">community blog directory</a>.</p>
        <div class="article-grid">${articles.map(articleCardHtml).join('')}
        </div>
      </div>
    </main>
  `;
  writeRouteFile('/articles', buildHtml({
    template,
    title: 'Technical Articles & Practical Guides',
    description: `Explore ${articles.length} original guides on AI, LLMs, Python, data science, math, physics, IoT, and personal finance—with worked examples and sources.`,
    canonicalUrl: `${SITE_URL}/articles`,
    jsonLd: [{
      '@context': 'https://schema.org',
      '@type': 'Blog',
      name: 'BlogAI Articles',
      description: `Explore ${articles.length} original guides on AI, LLMs, Python, data science, math, physics, IoT, and personal finance—with worked examples and sources.`,
      url: `${SITE_URL}/articles`,
      blogPost: articles.map(a => {
        const img = a.image || a.contentImages?.[0];
        return {
          '@type': 'BlogPosting',
          headline: a.title,
          description: a.description,
          url: `${SITE_URL}/articles/${a.slug}`,
          datePublished: a.publishedAt,
          dateModified: a.updatedAt,
          author: buildAuthorSchema(a.author, a.authorType),
          ...(img ? { image: img.startsWith('http') ? img : `${SITE_URL}${img}` } : {}),
        };
      }),
    }, buildBreadcrumbSchema([{ label: 'Articles' }], '/articles')],
    bodyContent: articlesBody,
  }));
  sitemapUrls.push({ section: 'pages', loc: `${SITE_URL}/articles`, lastmod: latestArticleDate });

  // 1d. Individual articles (/articles/:articleSlug) with the full content in the HTML
  for (const a of articles) {
    const relatedArticles = a.relatedArticles.map(slug => articles.find(x => x.slug === slug)).filter(Boolean);
    const relatedBlogs = a.relatedBlogs.map(slug => blogs.find(b => b.slug === slug)).filter(Boolean);
    const { html: bodyHtml, toc } = articleContent(a.slug);
    const tocHtml = a.showToc && toc.length > 0
      ? `<nav class="article-toc" aria-label="Table of contents"><p class="article-toc-title">On this page</p><ol class="article-toc-list">${toc.map(t => `<li class="article-toc-item level-${t.level}"><a href="#${t.id}">${escapeHtml(t.text)}</a></li>`).join('')}</ol></nav>`
      : '';
    const updatedHtml = a.updatedAt !== a.publishedAt
      ? ` · Updated <time datetime="${a.updatedAt}">${formatDate(a.updatedAt)}</time>`
      : '';
    const articleBody = `
      <main id="main-content">
        <div class="container">
          <nav aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li><a href="/articles">Articles</a></li><li>${escapeHtml(a.title)}</li></ol></nav>
        </div>
        <article class="container article-layout">
          <header class="article-header">
            <p>${a.categories.map(c => `<a href="/category/${c.slug}">${escapeHtml(c.name)}</a>`).join(' ')}</p>
            <h1 class="article-title">${escapeHtml(a.title)}</h1>
            <p class="article-lead">${escapeHtml(a.description)}</p>
            <p class="article-meta">By ${escapeHtml(a.author)} · Published <time datetime="${a.publishedAt}">${formatDate(a.publishedAt)}</time>${updatedHtml} · ${a.readingTimeMinutes} min read</p>
          </header>
          ${a.image ? `<figure class="article-featured-image"><img src="${escapeHtml(a.image)}" alt="${escapeHtml(a.imageAlt)}" /></figure>` : ''}
          ${tocHtml}
          <div class="article-content">${bodyHtml}</div>
          ${a.tags.length ? `<footer class="article-footer"><h2>Tags</h2>${a.tags.map(t => `<a href="/tag/${t.slug}">#${escapeHtml(t.name)}</a>`).join(' ')}</footer>` : ''}
        </article>
        <div class="container">
          ${relatedArticles.length ? `<section><h2>Related articles</h2><ul>${relatedArticles.map(r => `<li><a href="/articles/${r.slug}">${escapeHtml(r.title)}</a></li>`).join('')}</ul></section>` : ''}
          ${a.categories[0] ? `<p>Explore more in <a href="/category/${a.categories[0].slug}">${escapeHtml(a.categories[0].name)}</a> or browse <a href="/articles">all articles</a>.</p>` : ''}
          ${relatedBlogs.length ? `<section><h2>From the blog directory</h2><ul>${relatedBlogs.map(b => `<li><a href="${escapeHtml(b.address)}" target="_blank" rel="noopener noreferrer">${escapeHtml(b.title)}</a> (<a href="/blog/${b.slug}">details</a>)</li>`).join('')}</ul></section>` : ''}
        </div>
      </main>
    `;

    const socialImage =
      a.image || a.contentImages?.find(img => !img.toLowerCase().endsWith('.svg')) || '';

    writeRouteFile(`/articles/${a.slug}`, buildHtml({
      template,
      title: a.seoTitle || a.title,
      description: a.description,
      canonicalUrl: a.canonicalUrl,
      ogType: 'article',
      image: socialImage,
      extraMeta: [
        { property: 'article:published_time', content: a.publishedAt },
        { property: 'article:modified_time', content: a.updatedAt },
        { property: 'article:author', content: a.author },
        { property: 'article:section', content: a.categories[0]?.name },
        ...a.tags.map(t => ({ property: 'article:tag', content: t.name })),
      ],
      jsonLd: [
        buildArticleSchema(a),
        buildArticleBreadcrumbSchema(a),
        ...(a.faqs?.length ? [buildFaqSchema(a)] : []),
      ].filter(Boolean),
      bodyContent: articleBody,
    }));
    // Articles first published elsewhere keep their external canonical and stay out of the sitemap
    if (a.isCanonicalLocal) {
      const images = [a.image, ...(a.contentImages || [])].filter(Boolean).map(img => (img.startsWith('http') ? img : `${SITE_URL}${img}`));
      sitemapUrls.push({ section: 'articles', loc: `${SITE_URL}/articles/${a.slug}`, lastmod: a.updatedAt, images: [...new Set(images)] });
    }
  }

  // 2. Categories (/category/:categorySlug)
  for (const cat of categories) {
    const catBlogs = blogs.filter(b => b.categorySlug === cat.slug);
    const catArticles = articles.filter(a => a.categories.some(c => c.slug === cat.slug));
    const catBody = `
      <header class="site-header">
        <div class="container"><a href="/" class="site-logo"><span class="logo-title">BlogAI</span></a></div>
      </header>
      <main id="main-content">
        <div class="container">
          <nav aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li>${escapeHtml(cat.name)}</li></ol></nav>
          <h1>${escapeHtml(cat.name)} Blogs</h1>
          <p>${escapeHtml(cat.description)}</p>
          ${catArticles.length ? `<section><h2>Articles in ${escapeHtml(cat.name)}</h2><div class="article-grid">${catArticles.map(articleCardHtml).join('')}</div></section>` : ''}
          <h2>${escapeHtml(cat.name)} blogs in the directory</h2>
          <div class="blog-grid">
            ${catBlogs.map(b => `
              <article class="blog-card">
                <h3><a href="/blog/${b.slug}">${escapeHtml(b.title)}</a></h3>
                <p>${escapeHtml(b.description || '')}</p>
                <a href="${escapeHtml(b.address)}" target="_blank" rel="noopener noreferrer">Visit Website</a>
              </article>
            `).join('')}
          </div>
        </div>
      </main>
    `;

    const catListItems = [
      ...catArticles.map(a => ({ name: a.title, url: `${SITE_URL}/articles/${a.slug}` })),
      ...catBlogs.map(b => ({ name: b.title, url: `${SITE_URL}/blog/${b.slug}` })),
    ];
    const catHtml = buildHtml({
      template,
      title: buildCategoryTitle(cat, catArticles.length),
      description: cat.description,
      canonicalUrl: `${SITE_URL}/category/${cat.slug}`,
      jsonLd: [{
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: `${cat.name} Blogs Directory`,
        description: cat.description,
        url: `${SITE_URL}/category/${cat.slug}`,
        numberOfItems: catListItems.length,
        mainEntity: {
          '@type': 'ItemList',
          numberOfItems: catListItems.length,
          itemListElement: catListItems.map((item, idx) => ({
            '@type': 'ListItem',
            position: idx + 1,
            name: item.name,
            url: item.url,
          })),
        },
      }, buildBreadcrumbSchema([{ label: cat.name }], `/category/${cat.slug}`)],
      bodyContent: catBody,
    });
    writeRouteFile(`/category/${cat.slug}`, catHtml);
    const catLastmod = catArticles.reduce((max, a) => (a.updatedAt > max ? a.updatedAt : max), '');
    sitemapUrls.push({ section: 'categories', loc: `${SITE_URL}/category/${cat.slug}`, lastmod: catLastmod });
  }

  // 3. Tags (/tag/:tagSlug) - directory tags plus tags used only by articles
  const allTags = [...tags];
  for (const a of articles) {
    for (const t of a.tags) {
      if (!allTags.some(x => x.slug === t.slug)) allTags.push({ name: t.name, slug: t.slug });
    }
  }
  for (const t of allTags) {
    const tagBlogs = blogs.filter(b => b.tags.some(tagText => slugify(tagText) === t.slug));
    const tagArticles = articles.filter(a => a.tags.some(x => x.slug === t.slug));
    const tagMeta = buildTagMeta(t, tagArticles.length, tagBlogs.length);
    const tagBody = `
      <header class="site-header">
        <div class="container"><a href="/" class="site-logo"><span class="logo-title">BlogAI</span></a></div>
      </header>
      <main id="main-content">
        <div class="container">
          <nav aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li>Tags</li><li>#${escapeHtml(t.name)}</li></ol></nav>
          <h1>#${escapeHtml(t.name)}</h1>
          <p>${escapeHtml(tagMeta.summary)}</p>
          ${tagArticles.length ? `<section><h2>Articles</h2><div class="article-grid">${tagArticles.map(articleCardHtml).join('')}</div></section>` : ''}
          <div class="blog-grid">
            ${tagBlogs.map(b => `
              <article class="blog-card">
                <h3><a href="/blog/${b.slug}">${escapeHtml(b.title)}</a></h3>
                <p>${escapeHtml(b.description || '')}</p>
                <a href="${escapeHtml(b.address)}" target="_blank" rel="noopener noreferrer">Visit Website</a>
              </article>
            `).join('')}
          </div>
        </div>
      </main>
    `;

    const tagHtml = buildHtml({
      template,
      title: tagMeta.title,
      description: tagMeta.description,
      canonicalUrl: `${SITE_URL}/tag/${t.slug}`,
      robots: tagMeta.robots,
      jsonLd: [{
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: `Articles and Blogs Tagged with #${t.name}`,
        url: `${SITE_URL}/tag/${t.slug}`,
        numberOfItems: tagBlogs.length + tagArticles.length,
      }, buildBreadcrumbSchema([{ label: 'Tags' }, { label: `#${t.name}` }], `/tag/${t.slug}`)],
      bodyContent: tagBody,
    });
    writeRouteFile(`/tag/${t.slug}`, tagHtml);
    // Single-item tag pages are noindexed, so they stay out of the sitemap.
    // lastmod comes from tagged articles; directory listings carry no modification dates.
    if (tagMeta.robots.startsWith('index')) {
      const tagLastmod = tagArticles.reduce((max, a) => (a.updatedAt > max ? a.updatedAt : max), '');
      sitemapUrls.push({ section: 'tags', loc: `${SITE_URL}/tag/${t.slug}`, lastmod: tagLastmod });
    }
  }

  // 4. Individual Blog Details (/blog/:blogSlug)
  for (const b of blogs) {
    const blogMeta = buildBlogMeta(b);
    const relatedArticles = articles
      .filter((a) => a.categories.some((c) => c.slug === b.categorySlug))
      .slice(0, 3);
    const otherCategoryBlogs = blogs
      .filter((other) => other.categorySlug === b.categorySlug && other.slug !== b.slug)
      .slice(0, 3);
    const blogRss = blogArticles[b.slug];
    const rssList = blogRss && Array.isArray(blogRss.articles) ? blogRss.articles.slice(0, 5) : [];
    const rssHtml = rssList.length > 0 ? `
          <section class="blog-rss-section">
            <h2>Latest from ${escapeHtml(b.title)}</h2>
            <div class="blog-rss-list">
              ${rssList.map((item) => `
                <article class="blog-rss-card">
                  <h3>
                    <a href="${escapeHtml(item.link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.title)}</a>
                  </h3>
                  ${item.date ? `<time datetime="${escapeHtml(item.date)}">${escapeHtml(item.date)}</time>` : ''}
                  ${item.description ? `<p>${escapeHtml(item.description)}</p>` : ''}
                  ${item.categories && item.categories.length ? `<div class="rss-card-tags">${item.categories.map((c) => `<span>#${escapeHtml(c)}</span>`).join(' ')}</div>` : ''}
                </article>
              `).join('')}
            </div>
          </section>` : '';

    const blogBody = `
      <header class="site-header">
        <div class="container header-container">
          <a href="/" class="site-logo">
            <span class="logo-title">BlogAI</span>
            <span class="logo-tag">Directory</span>
          </a>
          <nav aria-label="Main navigation">
            <a href="/articles">Articles</a>
            <a href="/directory">Blog Directory</a>
            <a href="/submit">Submit a Blog</a>
          </nav>
        </div>
      </header>
      <main id="main-content">
        <div class="container">
          <nav aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li><a href="/category/${b.categorySlug}">${escapeHtml(b.category)}</a></li><li>${escapeHtml(b.title)}</li></ol></nav>
          <article>
            <h1>${escapeHtml(b.title)}</h1>
            <p>${escapeHtml(b.description || `Curated ${b.category} publication.`)}</p>
            <div>
              <strong>Official Website:</strong> <a href="${escapeHtml(b.address)}" target="_blank" rel="noopener noreferrer">${escapeHtml(b.address)}</a>
            </div>
            ${b.feed ? `<div><strong>RSS Feed:</strong> <a href="${escapeHtml(b.feed)}" target="_blank" rel="noopener noreferrer">${escapeHtml(b.feed)}</a></div>` : ''}
            <div>
              <strong>Category:</strong> <a href="/category/${b.categorySlug}">${escapeHtml(b.category)}</a>
            </div>
            <div>
              <strong>Tags:</strong>
              ${b.tags.map((tagText) => `<a href="/tag/${slugify(tagText)}">#${escapeHtml(tagText)}</a>`).join(' ')}
            </div>
          </article>
          ${rssHtml}
          ${relatedArticles.length ? `
          <section>
            <h2>Related Articles in ${escapeHtml(b.category)}</h2>
            <div class="article-grid">${relatedArticles.map(articleCardHtml).join('')}</div>
          </section>` : ''}
          ${otherCategoryBlogs.length ? `
          <section>
            <h2>Similar ${escapeHtml(b.category)} Blogs</h2>
            <ul>
              ${otherCategoryBlogs.map((o) => `<li><a href="/blog/${o.slug}">${escapeHtml(o.title)}</a> - ${escapeHtml(o.description || `Curated ${o.category} publication.`)}</li>`).join('')}
            </ul>
          </section>` : ''}
        </div>
      </main>
    `;

    const blogHtml = buildHtml({
      template,
      title: blogMeta.title,
      description: blogMeta.description,
      robots: blogMeta.robots,
      canonicalUrl: `${SITE_URL}/blog/${b.slug}`,
      jsonLd: [{
        '@context': 'https://schema.org',
        '@type': 'Blog',
        name: b.title,
        url: b.address,
        description: b.description || `Curated ${b.category} blog.`,
        inLanguage: b.language || 'en',
        author: b.author ? { '@type': 'Person', name: b.author } : undefined,
      }, buildBreadcrumbSchema(
        [{ label: b.category, path: `/category/${b.categorySlug}` }, { label: b.title }],
        `/blog/${b.slug}`
      )],
      bodyContent: blogBody,
    });
    writeRouteFile(`/blog/${b.slug}`, blogHtml);
    // Listings without a real description are thin generated pages: noindexed and left out
    if (blogMeta.robots.startsWith('index')) sitemapUrls.push({ section: 'blogs', loc: `${SITE_URL}/blog/${b.slug}` });
  }

  // 5. Submit (/submit)
  const submitHtml = buildHtml({
    template,
    title: 'Submit a Publication',
    description: 'Recommend an independent blog in AI, programming, engineering, math, physics, science, automotive tech, nutrition, or finance for BlogAI Directory.',
    canonicalUrl: `${SITE_URL}/submit`,
    bodyContent: `<main id="main-content"><div class="container"><h1>Submit a Blog for Review</h1><p>Suggest high-signal publications for inclusion in the directory.</p></div></main>`,
  });
  writeRouteFile('/submit', submitHtml);
  sitemapUrls.push({ section: 'pages', loc: `${SITE_URL}/submit` });

  // 6. About (/about)
  const aboutHtml = buildHtml({
    template,
    title: 'About the Directory',
    description: 'Learn about the mission, open architecture, and curation standards behind the BlogAI community blog directory.',
    canonicalUrl: `${SITE_URL}/about`,
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'AboutPage',
      name: 'About BlogAI Directory',
      url: `${SITE_URL}/about`,
    },
    bodyContent: `<main id="main-content"><div class="container"><h1>About BlogAI Directory</h1><p>An open directory connecting curious minds with independent technical blogs.</p></div></main>`,
  });
  writeRouteFile('/about', aboutHtml);
  sitemapUrls.push({ section: 'pages', loc: `${SITE_URL}/about` });

  // 7. Guidelines (/guidelines)
  const guidelinesHtml = buildHtml({
    template,
    title: 'Submission Guidelines',
    description: 'Review the editorial and technical quality guidelines for listing blogs in the BlogAI directory.',
    canonicalUrl: `${SITE_URL}/guidelines`,
    bodyContent: `<main id="main-content"><div class="container"><h1>Submission &amp; Quality Guidelines</h1></div></main>`,
  });
  writeRouteFile('/guidelines', guidelinesHtml);
  sitemapUrls.push({ section: 'pages', loc: `${SITE_URL}/guidelines` });

  // 8. Privacy (/privacy)
  const privacyHtml = buildHtml({
    template,
    title: 'Privacy Policy',
    description:
      "BlogAI's privacy policy: what Google Analytics and Google Fonts receive when you browse, and what the blog submission form collects.",
    canonicalUrl: `${SITE_URL}/privacy`,
    bodyContent: `<main id="main-content"><div class="container"><h1>Privacy Policy</h1><p>What BlogAI collects when you read articles, browse the directory, or submit a blog.</p><h2>Analytics (Google Analytics)</h2><p>We use Google Analytics 4, which sets first-party cookies and receives the pages you view, the referring page, browser and device details, and an approximate location. You can block it with the Google Analytics opt-out browser add-on or a content blocker.</p><h2>Fonts</h2><p>Fonts are loaded from Google Fonts, which receives your IP address and browser details.</p><h2>Community Blog Submissions</h2><p>Details you enter in the submission form, plus basic technical details from your browser, are used only to review submissions and are never published or shared with third parties.</p></div></main>`,
  });
  writeRouteFile('/privacy', privacyHtml);
  sitemapUrls.push({ section: 'pages', loc: `${SITE_URL}/privacy` });

  // 9. 404 (404.html)
  const notFoundHtml = buildHtml({
    template,
    title: '404 - Page Not Found',
    description: 'The requested page could not be found.',
    canonicalUrl: '',
    robots: 'noindex, nofollow',
    bodyContent: `<main id="main-content"><div class="container"><h1>404 - Page Not Found</h1><p>The page you requested does not exist.</p><a href="/">Return Home</a></div></main>`,
  });
  writeRouteFile('/404', notFoundHtml);

  // 10. Sitemaps: one file per section (so Search Console reports coverage per section)
  // plus sitemap.xml as the index referenced by robots.txt
  const maxDate = (dates) => dates.reduce((max, d) => (d && d > max ? d : max), '');
  const sitemapFiles = [];
  for (const section of SITEMAP_SECTIONS) {
    const urls = sitemapUrls.filter((u) => u.section === section);
    if (urls.length === 0) continue;
    const fileName = `sitemap-${section}.xml`;
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${urls.some(u => u.images?.length) ? ' xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"' : ''}>
${urls.map(u => `  <url>
    <loc>${escapeHtml(u.loc)}</loc>${u.lastmod ? `
    <lastmod>${u.lastmod}</lastmod>` : ''}${(u.images || []).map(img => `
    <image:image><image:loc>${escapeHtml(img)}</image:loc></image:image>`).join('')}
  </url>`).join('\n')}
</urlset>
`;
    fs.writeFileSync(path.join(DIST_DIR, fileName), xml, 'utf-8');
    sitemapFiles.push({ loc: `${SITE_URL}/${fileName}`, lastmod: maxDate(urls.map((u) => u.lastmod)) });
  }
  const unsectioned = sitemapUrls.filter((u) => !SITEMAP_SECTIONS.includes(u.section));
  if (unsectioned.length > 0) {
    throw new Error(`Sitemap URLs without a known section: ${unsectioned.map((u) => u.loc).join(', ')}`);
  }
  const sitemapIndexXml = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapFiles.map(f => `  <sitemap>
    <loc>${f.loc}</loc>${f.lastmod ? `
    <lastmod>${f.lastmod}</lastmod>` : ''}
  </sitemap>`).join('\n')}
</sitemapindex>
`;
  fs.writeFileSync(path.join(DIST_DIR, 'sitemap.xml'), sitemapIndexXml, 'utf-8');

  // RSS feed of first-party articles (linked from every page head; Google also accepts it as a sitemap)
  const feedArticles = articles.filter(a => a.isCanonicalLocal);
  const rfc822 = (date) => new Date(`${date}T00:00:00Z`).toUTCString();
  const feedXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>BlogAI Articles</title>
    <link>${SITE_URL}/articles</link>
    <description>Original articles published by BlogAI.</description>
    <language>en</language>
    <atom:link href="${SITE_URL}/feed.xml" rel="self" type="application/rss+xml" />${feedArticles.length ? `
    <lastBuildDate>${rfc822(latestArticleDate)}</lastBuildDate>` : ''}
${feedArticles.map(a => `    <item>
      <title>${escapeHtml(a.title)}</title>
      <link>${SITE_URL}/articles/${a.slug}</link>
      <guid isPermaLink="true">${SITE_URL}/articles/${a.slug}</guid>
      <pubDate>${rfc822(a.publishedAt)}</pubDate>
      <description>${escapeHtml(a.description)}</description>
${a.categories.map(c => `      <category>${escapeHtml(c.name)}</category>`).join('\n')}
    </item>`).join('\n')}
  </channel>
</rss>
`;
  fs.writeFileSync(path.join(DIST_DIR, 'feed.xml'), feedXml, 'utf-8');

  // Copy feed.opml to dist/
  const rootOpml = path.join(ROOT_DIR, 'feed.opml');
  if (fs.existsSync(rootOpml)) {
    fs.copyFileSync(rootOpml, path.join(DIST_DIR, 'feed.opml'));
  }

  // The manifest is a build input only; do not publish it with the site
  fs.rmSync(path.join(DIST_DIR, '.vite'), { recursive: true, force: true });

  const pageCount = 8 + articles.length + categories.length + allTags.length + blogs.length;
  console.log(`[SUCCESS] Pre-rendered ${pageCount} static pages and generated a sitemap index with ${sitemapFiles.length} sitemaps and ${sitemapUrls.length} canonical URLs.`);
}

runPrerender().catch(err => {
  console.error('[ERROR] Prerender failed:', err);
  process.exit(1);
});

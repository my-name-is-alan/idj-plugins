/**
 * 911爆料 · iDuanJu idj1 video plugin
 *
 * Site sections:
 * - 首页: /
 * - 今日大瓜: /category/jrgb/
 *
 * The article DOM mixes text, encrypted images and one or more DPlayer instances in a single
 * `.post-content` tree. `detail()` converts that tree into an ordered `blocks` array. The host
 * renders each block in-place, shows video cards as posters, and launches its normal player only
 * after the user taps a card.
 *
 * Maintenance map:
 * - listUrl()/searchUrl(): page paths and pagination
 * - parseItems(): article cards; ads use `article.post-list-ad` and are deliberately ignored
 * - parseArticle(): title, cover, body blocks and video episodes
 * - parseVideo(): `.dplayer[data-config]` JSON, including fallback lines in `video.urls`
 * - IMAGE_TRANSFORM: AES-128-CBC parameters used by the site's image loader
 */

// The release page is stable while its bet.* routes rotate. Resolve it periodically and prefer the
// current route when authorized. Newly discovered routes prompt for permission; authorized but
// unavailable routes fall back to the fixed, declared entries.
const DOMAIN_RELEASE_URL = 'https://911bla.com/';
const FALLBACK_SITE = 'https://blw66.com';
const STABLE_SITE = 'https://d9altmxkp5q0i.cloudfront.net';
const SITE_REFRESH_MS = 2 * 60 * 60 * 1000;
const SITE_STATE = {
  base: FALLBACK_SITE,
  checkedAt: 0,
  promise: null,
  permissionError: null,
  hosts: {}
};
const SITE_DOMAIN = /(^|\.)(?:lhgyonrx\.cc|nietkirs\.cc|ggikcnch\.cc|bdpxnamv\.cc|fvbxhiqw\.cc|pvopgbrm\.cc|wbntinmk\.cc|911bla\.com|911bb9\.com|blw66\.com|911bl\.com|911blw\.com|911blapp\.com|hlj\.fun|hlj01\.net|ocdjlxow\.cc|d9altmxkp5q0i\.cloudfront\.net)$/i;
const USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) ' +
  'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';

// Mirrors /usr/plugins/tbxw/js/zzz.js on the site. The plugin never decrypts in JavaScript:
// it supplies the transform and the App performs the bounded native image decode.
const IMAGE_TRANSFORM = {
  type: 'aes',
  key: 'f5d965df75336270',
  iv: '97b60394abc2fbe1',
  keyEncoding: 'utf8',
  ivEncoding: 'utf8',
  mode: 'cbc',
  padding: 'pkcs7'
};

const ENCRYPTED_IMAGE_PATH = /\/(?:xiao|upload|upload_01|uploads|hc237|upload-images)\//i;
const PROMO_TEXT = /(?:最新吃瓜地址|永久回家地址|永久网站地址|回家邮箱|911爆料官方app)/i;
const AD_TITLE = /(?:广告|推广|赞助|商务合作|新葡京|威尼斯人|澳门博彩|棋牌|彩票|娱乐城|首存|注册送|充值优惠|最新地址|永久地址|回家地址|备用网址|官方app|官方直营|app直播|章鱼导航|官方QQ群|AI换脸|立即下载)/i;
const AD_CARD_CLASS = /(?:post-list-ad|post-card-ads|ad-item|ad-slot|advert|promotion|promo(?:tion)?[-_]?|pgx-card|sponsor)/i;
const AD_MARKER_SELECTOR = [
  '.post-card-ads',
  '.ad-item',
  '.post-list-ad',
  '.pgx-card',
  '[data-ad-id]',
  '[data-ad-slot-key]',
  '[data-creative-id]',
  'a[rel~="sponsored"]'
].join(',');
const GENERIC_TITLE_PREFIX = /^(?:\d|最新|今日|热点|爆料|视频|高清|原创|网友|抖音|快手)/i;

function siteBase() {
  return SITE_STATE.base;
}

// Fallback only when the visible top navigation cannot be parsed. Keep this in the same order
// as the site's primary navbar; dynamically parsed links always take precedence.
const FALLBACK_CATEGORIES = [
  ['jrgb', '今日大瓜'],
  ['aidj', 'AI短剧'],
  ['shijiebei', '优先投放区'],
  ['mrds', '每日大赛'],
  ['ssdbl', '热点吃瓜'],
  ['blqw', '猎奇吃瓜'],
  ['hjsq', '海角社区'],
  ['crfys', '午夜剧场'],
  ['thjx', '探花经典'],
  ['fljq', '福利视频'],
  ['dmhv', '动漫天堂'],
  ['crlz', '网黄专辑'],
  ['bgzq', '反差爆料'],
  ['tksm', '偷窥泄密'],
  ['rmgb', '911独家爆料'],
  ['xyss', '校园吃瓜'],
  ['whbl', '网红黑料'],
  ['zksr', 'SM专区'],
  ['slec', '影视床戏'],
  ['sgpjs', '水果派解说'],
  ['rlph', '黑料排行'],
  ['mxhl', '明星吃瓜'],
  ['kpzj', '看片专辑'],
  ['ntll', '男男女女']
];

function cleanText(value) {
  return String(value == null ? '' : value)
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t\r\n]+/g, ' ')
    .trim();
}

function pageNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 1;
}

function absoluteUrl(value, base) {
  let url = cleanText(value)
    .replace(/&amp;/g, '&')
    .replace(/\\\//g, '/');
  if (!url || /^(?:data|javascript|about):/i.test(url)) return '';
  if (url.indexOf('//') === 0) url = 'https:' + url;
  return host.url.resolve(base || siteBase() + '/', url);
}

function requestHeaders(referer) {
  return {
    'User-Agent': USER_AGENT,
    'Referer': referer || siteBase() + '/',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6'
  };
}

function mediaHeaders(pageUrl) {
  return {
    'User-Agent': USER_AGENT,
    'Referer': pageUrl || siteBase() + '/',
    'Accept': '*/*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6'
  };
}

async function requestPage(url, referer) {
  const target = absoluteUrl(url, referer || siteBase() + '/');
  if (!target) throw host.error('E_PARSE', '页面地址为空');
  const res = await host.http.request({
    url: target,
    headers: requestHeaders(referer),
    timeout: 20000
  });
  if (res.status === 404) throw host.error('E_NOT_FOUND', '页面不存在：' + target);
  if (res.status < 200 || res.status >= 300) {
    throw host.error('E_HTTP', 'HTTP ' + res.status + '：' + target);
  }
  const body = String(res.body == null ? '' : res.body);
  if (!body.trim()) throw host.error('E_PARSE', '页面正文为空：' + target);
  const finalUrl = res.url || target;
  rememberSiteUrl(finalUrl);
  return {
    body: body,
    url: finalUrl,
    doc: host.html.parse(body, finalUrl)
  };
}

function listUrl(category, page) {
  const id = cleanText(category) || 'home';
  const p = pageNumber(page);
  if (id === 'home') return siteBase() + '/' + (p > 1 ? 'page/' + p + '/' : '');
  return siteBase() + '/category/' + encodeURIComponent(id) + '/' + (p > 1 ? p + '/' : '');
}

function searchUrl(keyword, page) {
  const q = cleanText(keyword);
  const p = pageNumber(page);
  return siteBase() + '/search/' + encodeURIComponent(q) + '/' + (p > 1 ? p + '/' : '');
}

function hostFromUrl(value) {
  const m = String(value == null ? '' : value).match(/^https?:\/\/([^/?#]+)/i);
  return m ? m[1].toLowerCase() : '';
}

function rememberSiteUrl(value) {
  const host = hostFromUrl(value);
  if (host) SITE_STATE.hosts[host] = true;
}

function siteHost() {
  return hostFromUrl(siteBase());
}

function isSiteHost(value) {
  const host = String(value == null ? '' : value).toLowerCase();
  return !!host && (host === siteHost() || SITE_STATE.hosts[host] === true || SITE_DOMAIN.test(host));
}

function permissionErrorFor(bases) {
  const hosts = [];
  const seen = {};
  for (const base of bases) {
    const domain = hostFromUrl(base);
    if (!domain || seen[domain]) continue;
    seen[domain] = true;
    hosts.push(domain);
  }
  return host.error(
    'E_PERMISSION',
    '发现站点新线路 ' + hosts.join('、')
      + ' 尚未授权。请打开「我的 → 插件管理 → 911爆料 → 可访问的域名 → 添加域名」，添加后返回重试。'
  );
}

function isPermissionError(error) {
  return String(error && (error.code || error.message) || error || '')
    .match(/E_PERMISSION|未授权|未声明|白名单|域名/i);
}

function releaseCandidateBases(body) {
  const encoded = String(body == null ? '' : body)
    .match(/Base64\.decode\(['"]([^'"]+)['"]\)/i);
  if (!encoded || !host.codec || typeof host.codec.base64Decode !== 'function') {
    return [];
  }

  let decoded;
  try {
    decoded = String(host.codec.base64Decode(encoded[1]) || '');
  } catch (_) {
    return [];
  }
  const normalized = decoded.replace(/\\\//g, '/');
  const roots = [];
  const seenRoots = {};
  const rootPattern = /words\.random\(\)\s*\+\s*['"]\.([a-z0-9.-]+)['"]/gi;
  let match;
  while ((match = rootPattern.exec(normalized)) !== null) {
    const root = String(match[1] || '').toLowerCase().replace(/^\.+|\.+$/g, '');
    if (!root || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(root)
        || root.indexOf('.') < 0 || !/[a-z]/i.test(root) || seenRoots[root]) continue;
    seenRoots[root] = true;
    roots.push(root);
  }

  const candidates = roots.map(function (root) {
    return 'https://bet.' + root;
  });
  const stablePattern = /https:\/\/[a-z0-9.-]+\.cloudfront\.net/i;
  const stable = normalized.match(stablePattern);
  if (stable) candidates.push(stable[0].replace(/\/+$/, ''));
  for (const candidate of candidates) rememberSiteUrl(candidate);
  return candidates;
}

async function probeSite(base) {
  const root = String(base || '').replace(/\/+$/, '');
  if (!/^https:\/\//i.test(root)) return false;
  const res = await host.http.request({
    url: root + '/',
    headers: {
      'User-Agent': USER_AGENT,
      'Referer': root + '/',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6'
    },
    timeout: 10000
  });
  const body = String(res.body == null ? '' : res.body);
  const valid = res.status >= 200 && res.status < 300 && body.length > 500
    && /(?:post-card|post-list|id=["']navbar|archives\/)/i.test(body);
  if (valid) rememberSiteUrl(res.url || root + '/');
  return valid;
}

async function refreshSite() {
  let discovered = [];
  try {
    const release = await host.http.request({
      url: DOMAIN_RELEASE_URL,
      headers: requestHeaders(DOMAIN_RELEASE_URL),
      timeout: 10000
    });
    if (release.status >= 200 && release.status < 300) {
      discovered = releaseCandidateBases(release.body);
    }
  } catch (_) {
    // Falling back to fixed sites is expected when the release page is unavailable.
  }

  const denied = [];
  if (typeof host.http.allowed === 'function') {
    for (const candidate of discovered) {
      if (!host.http.allowed(candidate + '/')) denied.push(candidate);
    }
  }
  if (denied.length) {
    const error = permissionErrorFor(denied);
    SITE_STATE.permissionError = error;
    host.log('[911bl] ' + error.message);
    throw error;
  }
  SITE_STATE.permissionError = null;

  const candidates = [];
  const seen = {};
  for (const candidate of discovered.concat([STABLE_SITE, FALLBACK_SITE])) {
    const base = String(candidate || '').replace(/\/+$/, '');
    if (!base || seen[base]) continue;
    seen[base] = true;
    candidates.push(base);
  }
  for (const candidate of candidates) {
    if (typeof host.http.allowed === 'function' && !host.http.allowed(candidate + '/')) {
      host.log('[911bl] 跳过未授权线路 ' + candidate + '，请在插件详情「可访问的域名」中添加');
      continue;
    }
    try {
      if (await probeSite(candidate)) {
        SITE_STATE.base = candidate;
        rememberSiteUrl(candidate);
        host.log('[911bl] 使用站点入口 ' + candidate);
        return candidate;
      }
    } catch (error) {
      if (isPermissionError(error)) {
        const deniedError = permissionErrorFor([candidate]);
        SITE_STATE.permissionError = deniedError;
        host.log('[911bl] ' + deniedError.message);
        throw deniedError;
      }
    }
  }
  return FALLBACK_SITE;
}

async function ensureSite() {
  // Node unit tests and older hosts without codec keep the deterministic fallback. The real App
  // always provides host.codec, which is required to unpack the release page.
  if (!host.codec || typeof host.codec.base64Decode !== 'function') {
    SITE_STATE.base = FALLBACK_SITE;
    return SITE_STATE.base;
  }
  if (SITE_STATE.permissionError) throw SITE_STATE.permissionError;
  if (SITE_STATE.checkedAt && Date.now() - SITE_STATE.checkedAt < SITE_REFRESH_MS) {
    return SITE_STATE.base;
  }
  if (!SITE_STATE.promise) {
    const refresh = refreshSite().then(function (base) {
      SITE_STATE.base = base;
      SITE_STATE.checkedAt = Date.now();
      return base;
    }).catch(function (error) {
      SITE_STATE.base = FALLBACK_SITE;
      SITE_STATE.checkedAt = Date.now();
      if (isPermissionError(error)) {
        SITE_STATE.permissionError = error;
        return FALLBACK_SITE;
      }
      return FALLBACK_SITE;
    });
    SITE_STATE.promise = refresh.then(function (base) {
      SITE_STATE.promise = null;
      return base;
    });
  }
  const base = await SITE_STATE.promise;
  if (SITE_STATE.permissionError) throw SITE_STATE.permissionError;
  return base;
}

function hasMore(doc) {
  return !!(doc.selectFirst('li.next a') || doc.selectFirst('link[rel="next"]'));
}

/**
 * Read the site's primary horizontal navigation rather than maintaining a stale copy of the
 * category list. Dropdown items and the older sidebar menu are deliberately excluded.
 *
 * Keep these categories flat. The host treats any non-empty `group` as an editorial section and
 * switches to a hero/poster-shelf layout; omitting it preserves the same single-feed list layout
 * used by the 91Porn plugin.
 */
function parseCategories(doc) {
  const out = [{ id: 'home', name: '首页', isHome: true }];
  const seen = { home: true };
  const links = doc.select('#navbar .navbar-nav.mr-auto > li.nav-item > a.nav-link');
  for (const link of links) {
    const href = cleanText(link.attr('href'));
    const m = href.match(/^\/category\/([^/?#]+)\/?(?:[?#].*)?$/i);
    if (!m) continue;
    let id = m[1];
    try {
      id = decodeURIComponent(id);
    } catch (_) {
      // Keep the raw path segment when the site publishes a malformed escape sequence.
    }
    const name = cleanText(link.text());
    if (!id || !name || seen[id]) continue;
    seen[id] = true;
    out.push({ id: id, name: name });
  }
  if (out.length > 1) return out;

  for (const row of FALLBACK_CATEGORIES) {
    out.push({ id: row[0], name: row[1] });
  }
  return out;
}

function imageUrl(node, base) {
  const raw = node.attr('data-xkrkllgl')
    || node.attr('data-original')
    || node.attr('data-src')
    || node.attr('src');
  return absoluteUrl(raw, base);
}

function imageNeedsDecrypt(url) {
  // QuickJS intentionally has no browser `URL` global. The host supplies host.url.resolve,
  // which is enough for relative links; this small parser is only for hostname/path tests.
  const m = String(url || '').match(/^https?:\/\/([^/?#]+)([^?#]*)/i);
  if (!m || !/(^|\.)vojggi\.cn$/i.test(m[1])) return false;
  return ENCRYPTED_IMAGE_PATH.test(m[2] || '');
}

function imageCaption(node) {
  const alt = cleanText(node.attr('alt'));
  const title = cleanText(node.attr('title'));
  const generic = /^(?:封面副本|图片|正文图片|zw|\d+\s+\d+W\d+px|img[-_ ]?\d+)$/i;
  if (alt && !generic.test(alt)) return alt;
  if (title && !generic.test(title)) return title;
  return '';
}

function archiveUrl(value, base) {
  const url = absoluteUrl(value, base || siteBase() + '/');
  const m = String(url).match(/^https:\/\/([^/]+)\/archives\/([^/?#]+)\/?/i);
  if (!m) return '';
  const host = m[1].toLowerCase();
  return isSiteHost(host) ? siteBase() + '/archives/' + m[2] + '/' : '';
}

function archivePathUrl(value, base) {
  const url = absoluteUrl(value, base || siteBase() + '/');
  const m = String(url).match(/^https:\/\/[^/]+\/archives\/([^/?#]+)\/?/i);
  return m ? siteBase() + '/archives/' + m[1] + '/' : '';
}

function isAdTitle(value) {
  return AD_TITLE.test(cleanText(value));
}

function isAdCard(card) {
  const cls = String(card.attr('class') || '').toLowerCase();
  if (AD_CARD_CLASS.test(cls) || card.attr('data-ad-id') || card.attr('data-creative-id')
      || card.attr('data-ad-slot-key')) return true;
  return !!card.selectFirst(AD_MARKER_SELECTOR);
}

/**
 * The card thumbnail is not an <img>; the theme writes it into an inline
 * loadBannerDirect('...') call. Parse that first and only then use generic image fallbacks.
 */
function cardCover(card, base) {
  const script = card.selectFirst('script');
  if (script) {
    const m = String(script.html() || '').match(/loadBannerDirect\(\s*['"]([^'"]+)/i);
    if (m) return absoluteUrl(m[1], base);
  }
  const img = card.selectFirst('img[data-xkrkllgl], img[data-original], img[data-src], img');
  return img ? imageUrl(img, base) : '';
}

function parseItems(doc, pageUrl) {
  const items = [];
  const seen = {};
  const seenTitles = {};
  const seenTopics = {};
  const cards = doc.select('article[itemtype*="BlogPosting"]');
  for (const card of cards) {
    if (isAdCard(card)) continue;

    const linkNode = card.selectFirst('a[href*="/archives/"]');
    if (!linkNode) continue;
    const rel = String(linkNode.attr('rel') || '').toLowerCase();
    if (/\b(?:sponsored|advertisement)\b/.test(rel)) continue;
    const id = archiveUrl(linkNode.attr('href'), pageUrl || siteBase() + '/');
    const title = cleanText(card.selectFirst('h2.post-card-title')?.text())
      .replace(/\s*热搜\s*HOT\s*$/i, '')
      || cleanText(card.selectFirst('[itemprop="headline"]')?.text());
    const titleKey = title.toLowerCase().replace(/[\s·•,，:：\-_|/]+/g, '');
    const published = card.selectFirst('[itemprop="datePublished"]');
    const date = cleanText(published?.attr('content') || published?.text()).slice(0, 10);
    const titleCompact = title.toLowerCase()
      .replace(/[\s·•,，。.!！?？:：;；\-_/|（）()【】\[\]「」'"“”]+/g, '');
    const topicKey = date && titleCompact.length >= 12 && !GENERIC_TITLE_PREFIX.test(titleCompact)
      ? titleCompact.slice(0, 7) + '@' + date
      : '';
    const cardText = cleanText(card.text());
    if (!id || !title || isAdTitle(title) || PROMO_TEXT.test(cardText)
        || seen[id] || seenTitles[titleKey] || (topicKey && seenTopics[topicKey])) continue;

    const info = cleanText(card.selectFirst('.post-card-info')?.text());
    // Ad slots that accidentally carry BlogPosting markup normally lack both publication
    // metadata and the site's category line. Do not promote such incomplete cards to content.
    if (!date && !info && !/\/search\//i.test(String(pageUrl || ''))) continue;

    seen[id] = true;
    seenTitles[titleKey] = true;
    if (topicKey) seenTopics[topicKey] = true;
    const item = { id: id, title: title };
    const cover = cardCover(card, pageUrl || siteBase() + '/');
    if (cover) {
      item.cover = cover;
      item.coverHeaders = mediaHeaders(pageUrl || siteBase() + '/');
      if (imageNeedsDecrypt(cover)) item.coverTransform = IMAGE_TRANSFORM;
    }

    if (date) item.remarks = date;

    const categories = info
      .split(/[•,，]/)
      .map(cleanText)
      .filter(function (s) { return s && s.indexOf('20') !== 0; })
      .slice(0, 4);
    if (categories.length) item.tags = categories;
    items.push(item);
  }
  return items;
}

async function loadList(url, referer) {
  const page = await requestPage(url, referer);
  return {
    page: page,
    items: parseItems(page.doc, page.url),
    hasMore: hasMore(page.doc)
  };
}

function parseJsonAttribute(node, name) {
  const raw = node.attr(name);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

function uniqueVideoUrls(config, pageUrl) {
  const urls = [];
  const seen = {};
  const video = config && config.video ? config.video : {};
  const add = function (raw) {
    const url = absoluteUrl(raw, pageUrl);
    if (!url || seen[url]) return;
    seen[url] = true;
    urls.push(url);
  };
  add(video.url);
  if (Array.isArray(video.urls)) {
    for (const row of video.urls) add(row && row.url);
  }
  return urls;
}

function parseVideo(node, pageUrl, index) {
  const config = parseJsonAttribute(node, 'data-config');
  if (!config) return null;
  const urls = uniqueVideoUrls(config, pageUrl);
  if (!urls.length) return null;
  const video = config.video || {};
  const title = cleanText(node.attr('data-video_title'))
    || cleanText(video.title)
    || '正文视频 ' + (index + 1);
  const poster = absoluteUrl(video.pic, pageUrl);
  return {
    index: index,
    config: config,
    urls: urls,
    title: title,
    poster: poster
  };
}

function parseBody(doc, pageUrl) {
  const root = doc.selectFirst('.post-content[itemprop="articleBody"]')
    || doc.selectFirst('.post-content');
  if (!root) throw host.error('E_PARSE', '详情页没有正文区域');

  // Collect actual heading strings first. The host DOM wrapper intentionally exposes a small,
  // security-focused API without tagName, so matching text lets us preserve heading styling
  // while still iterating one ordered selector.
  const headingTexts = {};
  for (const h of root.select('h1, h2, h3, h4')) {
    const text = cleanText(h.text());
    if (text) headingTexts[text] = true;
  }

  const nodes = root.select('h1, h2, h3, h4, p, blockquote, .dplayer');
  const blocks = [];
  const videos = [];
  const seenImages = {};
  const seenVideos = {};

  for (const node of nodes) {
    const cls = String(node.attr('class') || '').toLowerCase();
    const isPlayer = cls.split(/\s+/).indexOf('dplayer') >= 0;
    if (isPlayer) {
      const configRaw = node.attr('data-config');
      if (!configRaw || seenVideos[configRaw]) continue;
      const video = parseVideo(node, pageUrl, videos.length);
      if (!video) continue;
      seenVideos[configRaw] = true;
      videos.push(video);
      blocks.push({
        type: 'video',
        url: video.urls[0],
        format: 'hls',
        poster: video.poster,
        posterHeaders: mediaHeaders(pageUrl),
        posterTransform: video.poster && imageNeedsDecrypt(video.poster) ? IMAGE_TRANSFORM : undefined,
        headers: mediaHeaders(pageUrl),
        caption: video.title
      });
      continue;
    }

    // DPlayer markup on this theme can be wrapped in a <p>. Its textContent contains all
    // controls and ad labels, so skip that paragraph and let the nested .dplayer block above
    // describe the video.
    const nestedPlayer = node.selectFirst('.dplayer');
    const text = cleanText(node.text());
    if (text && !nestedPlayer) {
      if (text.indexOf('关键词：') === 0 || text === '热门爆料') break;
      if (!PROMO_TEXT.test(text)) {
        blocks.push({
          type: 'text',
          text: text,
          style: headingTexts[text] ? 'heading' : undefined
        });
      }
    }

    const images = node.select('img[data-xkrkllgl], img[data-original], img[data-src]');
    for (const image of images) {
      const url = imageUrl(image, pageUrl);
      if (!url || seenImages[url]) continue;
      seenImages[url] = true;
      blocks.push({
        type: 'image',
        url: url,
        caption: imageCaption(image),
        headers: mediaHeaders(pageUrl),
        transform: imageNeedsDecrypt(url) ? IMAGE_TRANSFORM : undefined
      });
    }
  }

  return { blocks: blocks, videos: videos, headingTexts: headingTexts };
}

/**
 * Some archive cards are curated second-level list pages. They contain no player, but expose
 * several primary `.btn-primary` links to child archive articles. Convert those into a nested
 * list instead of pretending the parent archive is a normal detail page.
 */
function parseNestedArchiveList(root, pageUrl, videoCount, headingTexts) {
  if (videoCount > 0) return null;
  const nodes = root.select('h2, h3, p, a[href*="/archives/"]');
  const items = [];
  const seen = {};
  let pendingTitle = '';
  let pendingCover = '';
  let pendingCaption = '';

  for (const node of nodes) {
    const cls = String(node.attr('class') || '').toLowerCase();
    const href = node.attr('href');
    if (href) {
      const isPrimaryButton = cls.split(/\s+/).indexOf('btn-primary') >= 0;
      // Article-sidebar "热门推荐" links also point at /archives/ but have no thumbnail. Only the
      // article's primary collection buttons belong to the nested list.
      if (!isPrimaryButton) {
        pendingCover = '';
        pendingCaption = '';
        continue;
      }
      const id = archiveUrl(href, pageUrl);
      const rel = String(node.attr('rel') || '').toLowerCase();
      const linkTitle = cleanText(node.text())
        .replace(/^[-–—\s]+/, '')
        .replace(/^\d{1,2}\s+/, '')
        .replace(/\s*点击观看\s*$/i, '');
      const title = cleanText(pendingTitle) || linkTitle;
      if (!id || !title || id === pageUrl || seen[id] || isAdTitle(title)
          || /\b(?:sponsored|advertisement)\b/.test(rel)) {
        pendingCover = '';
        pendingCaption = '';
        continue;
      }
      seen[id] = true;
      const item = { id: id, title: title };
      if (pendingCover) {
        item.cover = pendingCover;
        item.coverHeaders = mediaHeaders(pageUrl);
        if (imageNeedsDecrypt(pendingCover)) item.coverTransform = IMAGE_TRANSFORM;
      }
      if (pendingCaption) item.remarks = pendingCaption;
      items.push(item);
      pendingCover = '';
      pendingCaption = '';
      continue;
    }

    const text = cleanText(node.text());
    if (text && headingTexts[text]) pendingTitle = text;
    const image = node.selectFirst('img[data-xkrkllgl], img[data-original], img[data-src]');
    if (image) {
      pendingCover = imageUrl(image, pageUrl);
      pendingCaption = imageCaption(image);
    }
  }

  if (items.length < 2) return null;
  return {
    mode: 'list',
    items: items.slice(0, 120),
    hasMore: false
  };
}

function parseDetail(doc, pageUrl) {
  const title = cleanText(doc.selectFirst('h1.post-title')?.text())
    || cleanText(doc.selectFirst('meta[property="og:title"]')?.attr('content'));
  if (!title) throw host.error('E_PARSE', '详情页没有标题');

  const body = parseBody(doc, pageUrl);
  if (!body.blocks.length) throw host.error('E_PARSE', '正文没有可展示内容');

  const root = doc.selectFirst('.post-content[itemprop="articleBody"]')
    || doc.selectFirst('.post-content');
  const nested = root ? parseNestedArchiveList(root, pageUrl, body.videos.length, body.headingTexts) : null;
  if (nested) {
    const first = nested.items.find(function (item) { return item.cover; });
    return {
      title: title,
      cover: first ? first.cover : '',
      coverHeaders: mediaHeaders(pageUrl),
      coverTransform: first && first.coverTransform ? first.coverTransform : undefined,
      desc: cleanText(doc.selectFirst('meta[property="og:description"]')?.attr('content')),
      mode: nested.mode,
      items: nested.items,
      hasMore: nested.hasMore,
      tags: cleanText(doc.selectFirst('meta[name="keywords"]')?.attr('content'))
        .split(',').map(cleanText).filter(Boolean).slice(0, 12)
    };
  }

  const firstImage = body.blocks.find(function (b) {
    return b.type === 'image' && b.url;
  });
  const desc = cleanText(doc.selectFirst('meta[property="og:description"]')?.attr('content'))
    || cleanText(body.blocks.find(function (b) { return b.type === 'text'; })?.text)
    || '';

  const episodes = body.videos.map(function (v, i) {
    return {
      id: 'video:' + i,
      name: body.videos.length > 1 ? '视频 ' + (i + 1) : '正文视频'
    };
  });

  const item = {
    title: title,
    desc: desc,
    episodes: episodes,
    totalEps: episodes.length,
    episodeLabel: episodes.length > 1 ? '共 ' + episodes.length + ' 段视频' : '长视频',
    lines: episodes.length ? [{ name: '正文视频', episodes: episodes }] : [],
    blocks: body.blocks
  };
  if (firstImage) {
    item.cover = firstImage.url;
    item.coverHeaders = firstImage.headers;
    if (firstImage.transform) item.coverTransform = firstImage.transform;
  }
  const keywords = cleanText(doc.selectFirst('meta[name="keywords"]')?.attr('content'));
  if (keywords) item.tags = keywords.split(',').map(cleanText).filter(Boolean).slice(0, 12);
  return item;
}

function detailUrl(value) {
  const raw = cleanText(value);
  if (!raw) throw host.error('E_PARSE', '详情 ID 为空');
  return archivePathUrl(raw, siteBase() + '/')
    || absoluteUrl(raw, siteBase() + '/');
}

export default {
  async init() {
    await ensureSite();
  },

  async home() {
    await ensureSite();
    const page = await requestPage(listUrl('home', 1), siteBase() + '/');
    const loaded = {
      items: parseItems(page.doc, page.url),
      hasMore: hasMore(page.doc)
    };
    const categories = parseCategories(page.doc);
    if (!loaded.items.length) throw host.error('E_PARSE', '首页没有可用内容');
    return { categories: categories, items: loaded.items };
  },

  async category({ id, page }) {
    await ensureSite();
    const category = cleanText(id) || 'home';
    const p = pageNumber(page);
    const loaded = await loadList(listUrl(category, p), siteBase() + '/');
    return {
      items: loaded.items,
      page: p,
      hasMore: loaded.hasMore && loaded.items.length > 0
    };
  },

  async search({ keyword, page }) {
    await ensureSite();
    const q = cleanText(keyword);
    if (!q) return { items: [], page: 1, hasMore: false };
    const p = pageNumber(page);
    const loaded = await loadList(searchUrl(q, p), siteBase() + '/');
    return {
      items: loaded.items,
      page: p,
      hasMore: loaded.hasMore && loaded.items.length > 0
    };
  },

  async detail({ id }) {
    await ensureSite();
    const url = detailUrl(id);
    const page = await requestPage(url, siteBase() + '/');
    return parseDetail(page.doc, page.url);
  },

  async play({ id, episodeId }) {
    await ensureSite();
    const url = detailUrl(id);
    const page = await requestPage(url, siteBase() + '/');
    const body = parseBody(page.doc, page.url);
    const m = String(episodeId || '').match(/^video:(\d+)$/);
    const index = m ? Number(m[1]) : 0;
    const video = body.videos[index] || body.videos[0];
    if (!video) throw host.error('E_PARSE', '正文中没有可用视频');

    const streams = video.urls.slice(0, 8).map(function (streamUrl, i) {
      return {
        name: i === 0 ? '默认线路' : '备用线路 ' + (i + 1),
        url: streamUrl,
        format: 'hls',
        headers: mediaHeaders(page.url)
      };
    });
    return {
      streams: streams,
      expiresAt: Math.floor(Date.now() / 1000) + 300
    };
  }
};

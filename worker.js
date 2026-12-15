// Newsletter Scout live search. Deploy this as a Cloudflare Worker module.
const DIRECTORY = 'https://letterradar.com/?q=';
const PLATFORMS = new Set(['substack', 'beehiiv', 'ghost', 'kit']);
const EMAIL_RE = /[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,}/gi;
const BAD_EMAIL = /@(example\.com|substack\.com|beehiiv\.com|kit\.com|convertkit\.com|sentry\.io)$/i;

function decode(s = '') {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_, n) => String.fromCodePoint(n[0].toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : Number(n)))
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/gi, (_, n) => ({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '})[n]);
}
function plain(s = '') { return decode(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim(); }
function first(s, regex) { return s.match(regex)?.[1] || ''; }
function groups(query) {
  const parts = query.match(/"[^"]+"|\S+/g) || [];
  const result = [[]];
  for (const token of parts) {
    if (/^(OR|\|)$/i.test(token)) { if (result.at(-1).length) result.push([]); continue; }
    result.at(-1).push(token.replace(/^"|"$/g, '').toLowerCase());
  }
  return result.filter(x => x.length).slice(0, 6);
}
function relevant(text, terms) {
  const hay = text.toLowerCase();
  return terms.some(group => group.every(term => hay.includes(term)));
}
async function get(url, limit = 600000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetch(url, {signal: controller.signal, headers: {'Accept': 'text/html,application/rss+xml,application/atom+xml;q=0.9'}});
    if (!response.ok) throw Error(`HTTP ${response.status}`);
    const final = new URL(response.url);
    if (final.protocol !== 'https:' && final.protocol !== 'http:') throw Error('Unexpected redirect');
    if (Number(response.headers.get('content-length')) > limit) throw Error('Response too large');
    const text = await response.text();
    if (text.length > limit) throw Error('Response too large');
    return text;
  } finally { clearTimeout(timer); }
}
function cards(html, branch) {
  const out = [];
  for (const card of html.match(/<article\b[^>]*class="[^"]*\bcard\b[^"]*"[^>]*>[\s\S]*?<\/article>/gi) || []) {
    const kind = plain(first(card, /<span\b[^>]*class="badge"[^>]*>([\s\S]*?)<\/span>/i)).toLowerCase();
    const host = plain(first(card, /<div\b[^>]*class="[^"]*\bmeta\b[^"]*"[^>]*>\s*<span[^>]*>([\s\S]*?)<\/span>/i)).toLowerCase();
    if (!PLATFORMS.has(kind) || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) continue;
    out.push({url: `https://${host}`, platform: kind,
      name: plain(first(card, /<h3[^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/i)),
      description: plain(first(card, /<p\b[^>]*class="summary"[^>]*>([\s\S]*?)<\/p>/i)),
      source: `Public directory: ${branch}`});
  }
  return out;
}
function tag(xml, name) {
  return first(xml, new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'i'));
}
function entries(xml) {
  const pieces = xml.match(/<(?:item|entry)(?:\s[^>]*)?>[\s\S]*?<\/(?:item|entry)>/gi) || [];
  return pieces.slice(0, 50).map(item => ({
    title: plain(tag(item, 'title')),
    link: plain(tag(item, 'link')) || first(item, /<link\b[^>]*href=["']([^"']+)["']/i),
    date: plain(tag(item, 'pubDate') || tag(item, 'published') || tag(item, 'updated') || tag(item, 'dc:date')),
    summary: plain(tag(item, 'description') || tag(item, 'summary')).slice(0, 500)
  })).filter(x => x.title && x.link && !Number.isNaN(Date.parse(x.date)));
}
function meta(html, key) {
  const tags = html.match(/<meta\b[^>]*>/gi) || [];
  for (const t of tags) {
    if (new RegExp(`(?:name|property)=["']${key}["']`, 'i').test(t)) return decode(first(t, /content=["']([^"']*)["']/i));
  }
  return '';
}
function publishedEmail(html, author) {
  const source = plain(html) + ' ' + [...html.matchAll(/mailto:([^"'\s<>?]+)/gi)].map(x => decode(x[1])).join(' ');
  const seen = new Set();
  const found = [];
  for (const match of source.matchAll(EMAIL_RE)) {
    const email = match[0].toLowerCase().replace(/\.$/, '');
    if (BAD_EMAIL.test(email) || seen.has(email) || email.length > 100) continue;
    seen.add(email);
    const nearby = source.slice(Math.max(0, match.index - 130), match.index + email.length + 80);
    found.push({email, type: author && nearby.toLowerCase().includes(author.toLowerCase()) ? 'owner (possible)' : /sponsor|advertis/i.test(nearby) ? 'advertising' : 'general'});
  }
  return found.sort((a,b) => (a.type.startsWith('owner') ? 0 : 1) - (b.type.startsWith('owner') ? 0 : 1))[0] || null;
}
async function inspect(candidate, terms, cutoff) {
  const home = candidate.url;
  const html = await get(home, 900000);
  const description = `${candidate.name} ${candidate.description} ${meta(html, 'description')} ${meta(html, 'og:description')}`;
  const feed = first(html, /<link\b(?=[^>]*type=["'][^"']*(?:rss|atom))[^>]*href=["']([^"']+)["'][^>]*>/i)
    || first(html, /<link\b(?=[^>]*href=["']([^"']+)["'])(?=[^>]*type=["'][^"']*(?:rss|atom))[^>]*>/i);
  const paths = [feed, candidate.platform === 'ghost' ? '/rss/' : '/feed', '/rss/'].filter(Boolean);
  let posts = [];
  for (const path of [...new Set(paths)]) {
    try {
      const url = new URL(path, home);
      if (url.hostname !== new URL(home).hostname) continue;
      posts = entries(await get(url.toString(), 1100000));
      if (posts.length) break;
    } catch { /* Try the next public feed. */ }
  }
  const matched = posts.filter(p => Date.parse(p.date) >= cutoff &&
    (relevant(description, terms) || relevant(`${p.title} ${p.summary}`, terms)))
    .sort((a,b) => Date.parse(b.date) - Date.parse(a.date));
  if (!matched.length) return {row: null, reason: posts.length ? 'no_recent_match' : 'no_public_feed'};
  const author = meta(html, 'author');
  let contact = publishedEmail(html, author);
  let contactSource = contact ? home : '';
  if (!contact) for (const path of ['/about', '/contact']) {
    try {
      const url = new URL(path, home).toString();
      contact = publishedEmail(await get(url, 500000), author);
      if (contact) { contactSource = url; break; }
    } catch { /* Some sites have no contact page. */ }
  }
  const subscriber = first(plain(html), /\b((?:over\s+|about\s+)?[\d,.]+\s*(?:million|[kKmM])?\+?\s+(?:free\s+)?(?:email\s+)?(?:subscribers|readers))\b/i);
  return {row: {
    newsletter: candidate.name || meta(html, 'og:site_name') || home, platform: candidate.platform,
    url: home, description: candidate.description, author, contact_email: contact?.email || '',
    contact_type: contact?.type || '', contact_source: contactSource, subscribers_public: subscriber,
    latest_matching_issue: matched[0].title, latest_matching_date: new Date(matched[0].date).toISOString().slice(0,10),
    latest_matching_url: matched[0].link, matching_issues: matched.length,
    observed_posts_30d: posts.filter(p => Date.parse(p.date) >= Date.now() - 30*86400000).length,
    matched_by: candidate.source
  }, reason: ''};
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    const allowed = env.ALLOWED_ORIGIN || 'https://oscarmars1011.github.io';
    const headers = {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control':'no-store', 'Vary':'Origin'};
    if (origin === allowed) headers['Access-Control-Allow-Origin'] = allowed;
    const reply = (value, status=200) => new Response(JSON.stringify(value), {status, headers});
    if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers: {...headers, 'Access-Control-Allow-Methods':'GET, OPTIONS'}});
    if (origin && origin !== allowed) return reply({error:'Origin not allowed. Set ALLOWED_ORIGIN to your Pages origin.'}, 403);
    const url = new URL(request.url);
    if (request.method !== 'GET') return reply({error:'GET required'}, 405);
    const query = (url.searchParams.get('q') || '').trim();
    const days = Number(url.searchParams.get('days') || 7);
    const terms = groups(query);
    if (!query || query.length > 150 || !terms.length || terms.length > 4 || !Number.isInteger(days) || days < 1 || days > 365) return reply({error:'Use 1–4 OR branches and a date window of 1–365 days.'}, 400);
    if (url.pathname === '/inspect') {
      const home = url.searchParams.get('url') || '';
      const kind = (url.searchParams.get('platform') || '').toLowerCase();
      const parsed = (() => { try { return new URL(home); } catch { return null; } })();
      if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port || !PLATFORMS.has(kind) ||
          !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(parsed.hostname) || /\.(?:local|internal|test|invalid)$/.test(parsed.hostname) ||
          home.length > 250) return reply({error:'Invalid newsletter URL'}, 400);
      const candidate = {url:parsed.origin, platform:kind, name:(url.searchParams.get('name') || '').slice(0,150),
        description:(url.searchParams.get('description') || '').slice(0,500), source:'Public directory'};
      try { return reply(await inspect(candidate, terms, Date.now() - days * 86400000)); }
      catch (error) { return reply({row:null, reason:'site_error', error:String(error).slice(0,120)}); }
    }
    if (url.pathname !== '/search') return reply({error:'Use GET /search?q=sales%20OR%20marketing&days=7'}, 404);
    const sources = [], candidates = new Map();
    for (const term of terms) {
      const branch = term.join(' ');
      try {
        const found = cards(await get(DIRECTORY + encodeURIComponent(branch)), branch);
        sources.push({query: branch, found: found.length});
        for (const candidate of found) if (!candidates.has(candidate.url)) candidates.set(candidate.url, candidate);
      } catch (error) { sources.push({query: branch, error: String(error).slice(0,120)}); }
    }
    return reply({query, days, candidates:[...candidates.values()].slice(0, 60), diagnostics:{sources, discovered:candidates.size,
      status: candidates.size ? 'complete' : 'discovery_failed'}});
  }
};

#!/usr/bin/env python3
"""Find recent public newsletter issues and their published contact details."""
import argparse
import csv
import datetime as dt
import email.utils
import html
import ipaddress
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from pathlib import Path

UA = "NewsletterScout/0.1 (+public newsletter research; one request per host at a time)"
EMAIL = re.compile(r"[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,}", re.I)
DATE = dt.timezone.utc
BAD_EMAIL = ("example.com", "substack.com", "beehiiv.com", "convertkit.com", "kit.com", "sentry.io")
HEADERS = ["keyword", "platform", "newsletter", "url", "author", "owner_email", "contact_email", "contact_type", "contact_source", "subscribers_public", "latest_matching_issue", "latest_matching_date", "latest_matching_url", "matching_issues", "observed_posts_30d", "matched_by"]
ISSUE_HEADERS = ["newsletter", "platform", "issue", "issue_url", "published", "summary", "keyword"]


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.title = ""
        self.text = []
        self.links = []
        self.feeds = []
        self.meta = {}
        self.in_title = False
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag in ("script", "style", "noscript"):
            self.skip += 1
        if tag == "title":
            self.in_title = True
        if tag == "meta":
            key = (a.get("property") or a.get("name") or "").lower()
            if key and a.get("content"):
                self.meta[key] = a["content"]
        if tag in ("a", "link") and a.get("href"):
            self.links.append((a["href"], a.get("rel", "")))
            if tag == "link" and ("rss" in a.get("type", "") + a.get("rel", "") or "atom" in a.get("type", "")):
                self.feeds.append(a["href"])

    def handle_endtag(self, tag):
        if tag in ("script", "style", "noscript"):
            self.skip = max(0, self.skip - 1)
        if tag == "title":
            self.in_title = False

    def handle_data(self, data):
        if not self.skip:
            if self.in_title:
                self.title += data
            self.text.append(data)

    @property
    def content(self):
        return " ".join(" ".join(self.text).split())


def parse_page(data):
    p = Page()
    p.feed(data.decode("utf-8", "replace"))
    return p


def safe_url(url):
    try:
        parts = urllib.parse.urlsplit(url.strip())
        if parts.scheme not in ("http", "https") or not parts.hostname or parts.username:
            return ""
        host = parts.hostname.lower()
        if host == "localhost" or host.endswith((".local", ".internal")):
            return ""
        try:
            if not ipaddress.ip_address(host).is_global:
                return ""
        except ValueError:
            pass
        return urllib.parse.urlunsplit((parts.scheme, parts.netloc.lower(), parts.path or "/", parts.query, ""))
    except ValueError:
        return ""


class Client:
    def __init__(self):
        self.errors = []
        self.last = {}

    def fetch(self, url, limit=2_000_000):
        url = safe_url(url)
        if not url:
            raise ValueError("Unsupported URL")
        host = urllib.parse.urlsplit(url).hostname
        wait = 0.65 - (time.monotonic() - self.last.get(host, 0))
        if wait > 0:
            time.sleep(wait)
        self.last[host] = time.monotonic()
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/rss+xml,application/atom+xml,application/json,text/html;q=0.9"})
            with urllib.request.urlopen(req, timeout=12) as resp:
                if not safe_url(resp.geturl()):
                    raise ValueError("Unsafe redirect")
                data = resp.read(limit + 1)
                if len(data) > limit:
                    raise ValueError("Response too large")
                return data, resp.geturl()
        except (OSError, ValueError, urllib.error.HTTPError) as exc:
            self.errors.append({"url": url, "error": str(exc)[:160]})
            raise


def xml_items(data):
    root = ET.fromstring(data)
    result = []
    for item in root.findall(".//item") + root.findall(".//{http://www.w3.org/2005/Atom}entry"):
        def field(*names):
            for name in names:
                el = item.find(name)
                if el is not None and el.text:
                    return el.text.strip()
            return ""
        link = field("link")
        if not link:
            for el in item.findall("{http://www.w3.org/2005/Atom}link"):
                if el.get("rel", "alternate") == "alternate":
                    link = el.get("href", "")
                    break
        result.append({"title": field("title", "{http://www.w3.org/2005/Atom}title"), "link": link, "date": field("pubDate", "{http://www.w3.org/2005/Atom}published", "{http://www.w3.org/2005/Atom}updated", "{http://purl.org/dc/elements/1.1/}date"), "summary": field("description", "{http://www.w3.org/2005/Atom}summary")})
    return result


def as_date(value):
    if not value:
        return None
    try:
        d = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        try:
            d = email.utils.parsedate_to_datetime(value)
        except (ValueError, TypeError):
            return None
    if not d:
        return None
    return d.replace(tzinfo=DATE) if d.tzinfo is None else d.astimezone(DATE)


def strip_markup(value):
    return " ".join(html.unescape(re.sub(r"<[^>]+>", " ", value or "")).split())


def platform(url):
    h = (urllib.parse.urlsplit(url).hostname or "").lower()
    if "substack" in h:
        return "substack"
    if "beehiiv" in h:
        return "beehiiv"
    if "kit.com" in h or "convertkit" in h:
        return "kit"
    if "ghost" in h:
        return "ghost"
    return "unknown"


def origin(url):
    p = urllib.parse.urlsplit(url)
    return f"{p.scheme}://{p.netloc}"


def query_groups(query):
    groups = [[]]
    for token in re.findall(r'"[^"]+"|\S+', query):
        if token.upper() in ("OR", "|"):
            if groups[-1]:
                groups.append([])
        else:
            groups[-1].append(token.strip('"').lower())
    return [group for group in groups if group]


def matches_query(text, groups):
    text = text.lower()
    return any(all(bool(re.search(r'(?<!\w)' + re.escape(term) + r'(?!\w)', text)) if len(term) <= 2 else term in text for term in group) for group in groups)


def directory_candidates(client, keyword, platforms):
    """Read the public results page of a free newsletter directory."""
    url = "https://letterradar.com/?" + urllib.parse.urlencode({"q": keyword})
    try:
        data, _ = client.fetch(url)
    except (OSError, ValueError):
        return {}
    markup = data.decode("utf-8", "replace")
    found = {}
    for card in re.findall(r"<article\b[^>]*class=\"[^\"]*\bcard\b[^\"]*\"[^>]*>(.*?)</article>", markup, re.I | re.S):
        badge = re.search(r'<span\b[^>]*class="badge"[^>]*>(.*?)</span>', card, re.I | re.S)
        meta = re.search(r'<div\b[^>]*class="[^"]*\bmeta\b[^"]*"[^>]*>\s*<span[^>]*>(.*?)</span>', card, re.I | re.S)
        summary = re.search(r'<p\b[^>]*class="summary"[^>]*>(.*?)</p>', card, re.I | re.S)
        title = re.search(r'<h3[^>]*>\s*<a[^>]*>(.*?)</a>', card, re.I | re.S)
        if not badge or not meta:
            continue
        kind = strip_markup(badge.group(1)).lower()
        host = strip_markup(meta.group(1)).lower().removeprefix("https://").removeprefix("http://").strip("/")
        if kind not in platforms or not re.fullmatch(r"[a-z0-9.-]+\.[a-z]{2,}", host):
            continue
        home = safe_url("https://" + host + "/")
        if home:
            base = origin(home)
            found[base] = {"url": base, "platform": kind, "source": "LetterRadar public search", "description_hint": strip_markup(summary.group(1)) if summary else "", "name_hint": strip_markup(title.group(1)) if title else "", "subscriber_hint": ""}
    if not found:
        client.errors.append({"url": url, "error": "No publication cards found; search may have no matches or page format changed"})
    return found


def goletter_candidates(client, keyword, platforms):
    """Fallback to GoLetter's public, server-rendered directory cards."""
    url = "https://directory.goletter.co/"
    try:
        data, _ = client.fetch(url)
    except (OSError, ValueError):
        return {}
    markup = data.decode("utf-8", "replace")
    found = {}
    cards = re.findall(r'<article\b[^>]*class="[^"]*\bnewsletter-card\b[^"]*"[^>]*>(.*?)</article>', markup, re.I | re.S)
    for card in cards:
        title = re.search(r'<h3\b[^>]*>(.*?)</h3>', card, re.I | re.S)
        name = strip_markup(title.group(1)) if title else ""
        summary = strip_markup(card)
        if not name or not matches_query(summary, query_groups(keyword)):
            continue
        links = [(strip_markup(label).lower(), html.unescape(href)) for href, label in re.findall(r'<a\b[^>]*href="([^"]+)"[^>]*>(.*?)</a>', card, re.I | re.S)]
        by_label = {label: safe_url(href) for label, href in links if label in ('subscribe', 'website', 'archive')}
        urls = [by_label.get(label) for label in ('subscribe', 'archive', 'website')]
        hosted = next((u for u in urls if u and platform(u) != 'unknown'), '')
        site = hosted or by_label.get('website') or by_label.get('archive') or by_label.get('subscribe')
        if not site:
            continue
        kind = platform(site)
        if kind not in platforms and not (kind == 'unknown' and len(platforms) == 4):
            continue
        base = origin(site)
        found.setdefault(base, {"url": base, "platform": kind, "source": "GoLetter public directory", "name_hint": name, "description_hint": summary[:500], "subscriber_hint": ""})
    if not cards:
        client.errors.append({"url": url, "error": "No directory cards found; page format may have changed"})
    return found


def search_candidates(client, keyword, platforms, pages):
    found = {}
    for group in query_groups(keyword)[:4]:
        branch = " ".join(group)
        for source in (directory_candidates(client, branch, platforms), goletter_candidates(client, branch, platforms), search_branch(client, branch, platforms, pages)):
            for home, candidate in source.items():
                found.setdefault(home, candidate)
    return found


def search_branch(client, keyword, platforms, pages):
    found = {}
    if "substack" in platforms:
        for page in range(pages):
            q = urllib.parse.urlencode({"query": keyword, "page": page})
            try:
                data, _ = client.fetch("https://substack.com/api/v1/publication/search?" + q)
                body = json.loads(data)
                items = body.get("results", [])
                if not items:
                    client.errors.append({"url": "substack publication search", "error": "Empty search page; possibly throttled"})
                    break
                for item in items:
                    pub = item.get("publication", item) if isinstance(item, dict) else {}
                    if not isinstance(pub, dict):
                        continue
                    sub = pub.get("subdomain") or pub.get("slug")
                    u = pub.get("canonical_url") or pub.get("url") or (f"https://{sub}.substack.com" if sub else "")
                    u = safe_url(u)
                    if u:
                        author_obj = pub.get("author") or (pub.get("authors") or [None])[0]
                        author_hint = author_obj.get("name", "") if isinstance(author_obj, dict) else author_obj if isinstance(author_obj, str) else ""
                        found.setdefault(origin(u), {"url": origin(u), "platform": "substack", "source": "substack search", "author_hint": author_hint, "description_hint": pub.get("description", ""), "subscriber_hint": pub.get("rough_num_free_subscribers") or pub.get("rough_num_free_subscribers_text") or ""})
                if not body.get("more"):
                    break
            except (OSError, ValueError, json.JSONDecodeError):
                break
    domains = {"beehiiv": "beehiiv.com", "kit": "kit.com", "ghost": "ghost.io"}
    for kind in platforms:
        if kind not in domains:
            continue
        query = f'{keyword} newsletter site:{domains[kind]}'
        url = "https://www.bing.com/search?" + urllib.parse.urlencode({"q": query, "format": "rss"})
        try:
            data, _ = client.fetch(url)
            for item in xml_items(data):
                u = safe_url(item["link"])
                if not u:
                    continue
                host = urllib.parse.urlsplit(u).hostname or ""
                if host == domains[kind] or host.endswith("." + domains[kind]):
                    base = origin(u)
                    found.setdefault(base, {"url": base, "platform": kind, "source": "web search", "subscriber_hint": ""})
        except (OSError, ValueError, ET.ParseError):
            pass
    return found


def read_feed(client, home, p, kind):
    candidates = [urllib.parse.urljoin(home, u) for u in p.feeds]
    if kind == "substack":
        candidates += [home.rstrip("/") + "/feed"]
    if kind == "ghost":
        candidates += [home.rstrip("/") + "/rss/"]
    seen = set()
    for url in candidates[:5]:
        if url in seen or urllib.parse.urlsplit(url).netloc != urllib.parse.urlsplit(home).netloc:
            continue
        seen.add(url)
        try:
            data, _ = client.fetch(url)
            if data.lstrip().startswith(b"<"):
                entries = xml_items(data)
                if entries:
                    return entries
        except (OSError, ValueError, ET.ParseError):
            continue
    if kind == "substack":
        try:
            data, _ = client.fetch(home.rstrip("/") + "/api/v1/archive?sort=new&limit=50&offset=0")
            entries = json.loads(data)
            if isinstance(entries, list):
                return [{"title": x.get("title", ""), "link": x.get("canonical_url") or home.rstrip("/") + "/p/" + x.get("slug", ""), "date": x.get("post_date", ""), "summary": x.get("description", "")} for x in entries if isinstance(x, dict)]
        except (OSError, ValueError, json.JSONDecodeError):
            pass
    return []


def published_contacts(client, home, first, author):
    pages = [(home, first)]
    contact_links = [href for href, _ in first.links] + ["/about", "/contact"]
    for href in contact_links:
        dest = urllib.parse.urljoin(home, href)
        parts = urllib.parse.urlsplit(dest)
        if parts.netloc != urllib.parse.urlsplit(home).netloc:
            continue
        if re.search(r"/(about|contact|advertis|sponsor)(?:[/-]|$)", parts.path, re.I):
            dest = safe_url(dest)
            if dest and all(u != dest for u, _ in pages) and len(pages) < 5:
                try:
                    data, _ = client.fetch(dest, limit=750_000)
                    pages.append((dest, parse_page(data)))
                except (OSError, ValueError):
                    continue
    candidates = []
    for url, page in pages:
        raw = page.content + " " + " ".join(urllib.parse.unquote(href) for href, _ in page.links if href.startswith("mailto:"))
        for match in EMAIL.finditer(raw):
            address = match.group().lower().rstrip(".")
            if address.split("@")[-1] in BAD_EMAIL or len(address) > 100:
                continue
            context = raw[max(0, match.start() - 130):match.end() + 90]
            is_owner = bool(author and len(author) > 3 and author.lower() in context.lower())
            typ = "owner" if is_owner else "advertising" if re.search(r"sponsor|advertis", context, re.I) else "general"
            candidates.append((0 if is_owner else 1 if typ == "general" else 2, address, typ, url))
    if not candidates:
        return "", "", "", ""
    candidates.sort()
    _, address, typ, source = candidates[0]
    owner_email = next((email for _, email, t, _ in candidates if t == "owner"), "")
    return owner_email, address, typ, source


def subscriber_text(text):
    m = re.search(r"\b(?:over\s+|more than\s+|about\s+|~\s*)?([\d,.]+\s*(?:million|[kKmM])?)\+?\s+(?:free\s+)?(?:email\s+)?(?:subscribers|readers)\b", text, re.I)
    return m.group(0)[:65] if m else ""


def investigate(client, candidate, keyword, cutoff, now):
    home = candidate["url"]
    data, final = client.fetch(home, limit=750_000)
    home = origin(final)
    p = parse_page(data)
    kind = platform(final) if platform(final) != "unknown" else candidate["platform"]
    name = p.meta.get("og:site_name") or candidate.get("name_hint") or p.title.split(" | ")[0].split(" - ")[0] or home
    author = p.meta.get("author") or candidate.get("author_hint", "")
    issues = []
    for item in read_feed(client, home, p, kind):
        date = as_date(item["date"])
        url = safe_url(item["link"])
        if date and url and date <= now + dt.timedelta(days=1):
            issues.append({"title": strip_markup(item["title"]), "link": url, "date": date, "summary": strip_markup(item["summary"])})
    issues.sort(key=lambda x: x["date"], reverse=True)
    groups = query_groups(keyword)
    description = (name + " " + p.meta.get("description", "") + " " + p.meta.get("og:description", "") + " " + candidate.get("description_hint", "")).lower()
    publication_matches = matches_query(description, groups)
    matches = [x for x in issues if x["date"] >= cutoff and (publication_matches or matches_query(x["title"] + " " + x["summary"], groups))]
    if not matches:
        return None, []
    owner, contact, typ, source = published_contacts(client, home, p, author)
    latest = matches[0]
    subscribers = subscriber_text(p.content) or str(candidate.get("subscriber_hint") or "")
    row = dict(zip(HEADERS, [keyword, kind, name, home, author, owner, contact, typ, source, subscribers, latest["title"], latest["date"].date().isoformat(), latest["link"], len(matches), sum(x["date"] >= now - dt.timedelta(days=30) for x in issues), candidate["source"]]))
    issue_rows = [dict(zip(ISSUE_HEADERS, [name, kind, x["title"], x["link"], x["date"].isoformat(), x["summary"][:300], keyword])) for x in matches]
    return row, issue_rows


def write_csv(path, columns, rows):
    with path.open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=columns)
        writer.writeheader()
        writer.writerows(rows)


def write_html(path, rows):
    payload = json.dumps(rows, ensure_ascii=False).replace("<", "\\u003c").replace("&", "\\u0026")
    path.write_text('''<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Newsletter Scout</title><style>body{font:16px system-ui;background:#f5f3ee;color:#191919;margin:0;padding:32px}main{max-width:1100px;margin:auto}h1{font-size:2rem}input{padding:14px;border:1px solid #999;border-radius:8px;width:min(100%,400px)}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px;margin-top:24px}article{background:white;border:1px solid #ddd;border-radius:12px;padding:20px}small{color:#555}a{color:#164a8a}dl{display:grid;grid-template-columns:110px 1fr;gap:8px;font-size:.9rem}dt{color:#666}dd{margin:0;overflow-wrap:anywhere}</style><main><h1>Newsletter Scout</h1><p id="count"></p><input id="filter" placeholder="Filter newsletter, platform, or issue" aria-label="Filter results"><p><a href="newsletters.csv">Download newsletters CSV</a> · <a href="issues.csv">Download matching issues CSV</a></p><div class="cards" id="cards"></div></main><script>const rows=''' + payload + ''';const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));const url=s=>/^https?:\\/\\//.test(s)?s:'#';function draw(){let q=document.querySelector('#filter').value.toLowerCase();let found=rows.filter(r=>[r.newsletter,r.platform,r.latest_matching_issue,r.keyword].join(' ').toLowerCase().includes(q));document.querySelector('#count').textContent=found.length+' newsletters with matching recent issues';document.querySelector('#cards').innerHTML=found.map(r=>`<article><small>${esc(r.platform)} · ${esc(r.latest_matching_date)}</small><h2><a href="${esc(url(r.url))}" target="_blank" rel="noopener">${esc(r.newsletter)}</a></h2><p><a href="${esc(url(r.latest_matching_url))}" target="_blank" rel="noopener">${esc(r.latest_matching_issue)}</a></p><dl><dt>Creator</dt><dd>${esc(r.author||'Unknown')}</dd><dt>Owner email</dt><dd>${esc(r.owner_email||'Not publicly identified')}</dd><dt>Contact</dt><dd>${esc(r.contact_email||'Not found')} ${esc(r.contact_type)}</dd><dt>Subscribers</dt><dd>${esc(r.subscribers_public||'Not public')}</dd><dt>Issues</dt><dd>${esc(r.matching_issues)} matching; ${esc(r.observed_posts_30d)} observed in 30 days</dd><dt>Found via</dt><dd>${esc(r.matched_by)}</dd></dl></article>`).join('')};document.querySelector('#filter').oninput=draw;draw()</script></html>''', encoding="utf-8")


def run(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--keyword", required=True)
    ap.add_argument("--days", type=int, default=7)
    ap.add_argument("--platforms", default="substack,beehiiv,kit,ghost")
    ap.add_argument("--max-sites", type=int, default=80)
    ap.add_argument("--search-pages", type=int, default=2)
    ap.add_argument("--urls", type=Path)
    ap.add_argument("--output", type=Path, default=Path("results"))
    args = ap.parse_args(argv)
    if not query_groups(args.keyword) or len(query_groups(args.keyword)) > 4:
        ap.error("Provide a keyword or up to four OR branches")
    if not 1 <= args.days <= 365 or not 1 <= args.max_sites <= 500 or not 1 <= args.search_pages <= 10:
        ap.error("days, max-sites, and search-pages must be positive and within limits")
    platforms = [x.strip().lower() for x in args.platforms.split(",")]
    if any(x not in ("substack", "beehiiv", "kit", "ghost") for x in platforms):
        ap.error("Unknown platform")
    client = Client()
    now = dt.datetime.now(DATE)
    candidates = search_candidates(client, args.keyword, platforms, args.search_pages)
    if args.urls and args.urls.exists():
        for line in args.urls.read_text(encoding="utf-8").splitlines():
            u = safe_url(line) if not line.lstrip().startswith("#") else ""
            if u:
                base = origin(u)
                candidates[base] = {"url": base, "platform": platform(u), "source": "seed URL", "subscriber_hint": ""}
    rows, issue_rows = [], []
    inspected, site_failures = 0, 0
    for c in list(candidates.values())[:args.max_sites]:
        try:
            row, issues = investigate(client, c, args.keyword, now - dt.timedelta(days=args.days), now)
            inspected += 1
            if row:
                rows.append(row)
                issue_rows.extend(issues)
        except (OSError, ValueError, ET.ParseError) as exc:
            site_failures += 1
            client.errors.append({"url": c["url"], "error": str(exc)[:160]})
    rows.sort(key=lambda x: x["latest_matching_date"], reverse=True)
    args.output.mkdir(parents=True, exist_ok=True)
    write_csv(args.output / "newsletters.csv", HEADERS, rows)
    write_csv(args.output / "issues.csv", ISSUE_HEADERS, issue_rows)
    write_html(args.output / "index.html", rows)
    status = "discovery_failed" if not candidates else "inspection_failed" if not inspected else "complete"
    (args.output / "run.json").write_text(json.dumps({"keyword": args.keyword, "days": args.days, "generated_utc": now.isoformat(), "status": status, "candidates": len(candidates), "sites_checked": inspected, "site_failures": site_failures, "matches": len(rows), "errors": client.errors}, indent=2), encoding="utf-8")
    print(f"Status: {status}. Discovered {len(candidates)} candidates; inspected {inspected}; found {len(rows)} matching newsletters. Results: {args.output.resolve()}")
    if status != "complete":
        raise SystemExit("Discovery/inspection failed. Open results/run.json for source errors; this is not a valid zero-result search.")


if __name__ == "__main__":
    run()

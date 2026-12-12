import datetime as dt
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import scout


class FakeClient:
    def __init__(self, pages):
        self.pages = pages
        self.errors = []

    def fetch(self, url, limit=2_000_000):
        if url not in self.pages:
            raise OSError("missing fixture " + url)
        return self.pages[url], url


class ScoutTest(unittest.TestCase):
    def test_search_query_is_not_dropped(self):
        self.assertEqual(scout.safe_url("https://substack.com/api/v1/publication/search?query=sales&page=1"), "https://substack.com/api/v1/publication/search?query=sales&page=1")

    def test_recent_matching_issue_and_published_contact(self):
        home = "https://example.substack.com"
        page = b'''<html><head><title>Project Notes</title><meta name="author" content="Jane Doe"><link rel="alternate" type="application/rss+xml" href="/feed"></head><body>12K subscribers <a href="/about">About</a></body></html>'''
        feed = b'''<rss><channel><item><title>Project management lessons</title><link>https://example.substack.com/p/one</link><pubDate>Fri, 11 Dec 2026 10:00:00 GMT</pubDate><description>Planning work</description></item><item><title>Project management old</title><link>https://example.substack.com/p/old</link><pubDate>Fri, 06 Nov 2026 10:00:00 GMT</pubDate></item></channel></rss>'''
        about = b'''<html><body>Contact Jane Doe at <a href="mailto:jane@projectnotes.co">jane@projectnotes.co</a></body></html>'''
        client = FakeClient({home: (page), home + "/feed": feed, home + "/about": about})
        now = dt.datetime(2026, 12, 12, tzinfo=dt.timezone.utc)
        with patch.object(scout.Client, "fetch", client.fetch):
            row, issues = scout.investigate(client, {"url": home, "platform": "substack", "source": "seed URL"}, "project management", now - dt.timedelta(days=3), now)
        self.assertEqual(row["owner_email"], "jane@projectnotes.co")
        self.assertEqual(row["subscribers_public"], "12K subscribers")
        self.assertEqual(row["matching_issues"], 1)
        self.assertEqual(len(issues), 1)

    def test_no_private_email_guessed_and_old_issue_excluded(self):
        home = "https://example.substack.com"
        page = b'<html><head><title>A newsletter</title><link type="application/rss+xml" href="/feed"></head></html>'
        feed = b'<rss><channel><item><title>Sales advice</title><link>https://example.substack.com/p/a</link><pubDate>Fri, 01 Jan 2021 10:00:00 GMT</pubDate></item></channel></rss>'
        client = FakeClient({home: page, home + "/feed": feed})
        now = dt.datetime(2026, 12, 12, tzinfo=dt.timezone.utc)
        row, _ = scout.investigate(client, {"url": home, "platform": "substack", "source": "seed URL"}, "sales", now - dt.timedelta(days=7), now)
        self.assertIsNone(row)

    def test_csv_and_dashboard_escape(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            row = dict.fromkeys(scout.HEADERS, "")
            row["newsletter"] = '<img src=x onerror=alert(1)>'
            scout.write_csv(out / "newsletters.csv", scout.HEADERS, [row])
            scout.write_html(out / "index.html", [row])
            self.assertIn("\\u003cimg", (out / "index.html").read_text())
            self.assertIn("newsletter", (out / "newsletters.csv").read_text(encoding="utf-8-sig"))


if __name__ == "__main__":
    unittest.main()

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

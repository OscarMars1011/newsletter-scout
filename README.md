# Newsletter Scout

A free, self-hosted newsletter lead finder. Enter a niche and a recent-issue window; get one row per publication, including the latest matching issue and contact addresses published on its website. No paid API, account, or AI key is required.

## Run locally

Requires Python 3.11 or newer. No packages to install.

```bash
python scout.py --keyword "project management" --days 7 --output results
```

Open `results/index.html` to browse and filter the results. `results/newsletters.csv` contains the leads and `results/issues.csv` contains the recent issues. To enrich specific newsletters as well as search, add `--urls seeds.txt`, with one site URL per line. `--platforms substack,beehiiv,kit,ghost` and `--max-sites 80` control coverage. `--days 3` or `--days 1` changes the issue window. The keyword must match the publication's name/description **or** the recent issue's title/summary. If the publication matches, all its recent public issues are listed.

## Run on GitHub without a server

Upload this folder to a **public** GitHub repository. In **Actions → Find newsletters → Run workflow**, enter a keyword and number of days. Download the `newsletter-results` artifact from the finished run and open its `index.html` or CSV. You can also run a daily search by setting `DAILY_KEYWORD` in the repository's Actions variables. Standard runners in public GitHub repositories are free under GitHub's current terms.

## What is collected

Substack discovery uses its public, unofficial publication search. Beehiiv, Kit and Ghost discovery uses a small number of public Bing RSS web searches. Bing may block or change that feed; if so the run continues with Substack and any URLs in `seeds.txt`. You can always paste specific sites via `--urls`. This is a best-effort search, **not a complete directory**.

The program checks RSS/Atom feeds when exposed, then Substack's public post archive as a fallback. Kit may show only selected posts; beehiiv publishers may not enable RSS. A missing feed or hidden issue means that publication can be omitted from a recent-issue search. Each source is fetched with a delay and a finite request limit. The tool does not access private issues, infer hidden subscriber counts, or guess email addresses.

Emails are extracted from publicly visible home, About, Contact, and Advertise pages. An email can belong to an editor, team, advertising department, or owner; the `contact_type` column distinguishes these *heuristically*. `owner_email` is filled only if the visible page text connects a named author with an email. Verify the address before outreach. Public subscriber estimates are recorded only when the site says “subscribers” or “readers” next to a number; otherwise the field is blank. Publication dates and frequency are based on observed public posts, not private email sends.

No result is also a useful diagnostic: check `results/run.json` for discovery counts, request errors and rejected candidates. Search engines and platform endpoints can change.

## Fields

`newsletters.csv`: keyword, platform, newsletter, url, author, owner_email, contact_email, contact_type, contact_source, subscribers_public, latest_matching_issue, latest_matching_date, latest_matching_url, matching_issues, observed_posts_30d, matched_by.

`issues.csv`: publication, platform, issue title, URL, publication date, summary, matched keyword.

## License

MIT; see `LICENSE`.

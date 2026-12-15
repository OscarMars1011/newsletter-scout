import {workbook} from './xlsx.js';

const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&quot;'}[c]));
const link = value => { try { const u = new URL(value); return u.protocol === 'https:' ? u.href : '#'; } catch { return '#'; } };
const KEY = 'newsletter-scout-saved-v2', CONFIG = 'newsletter-scout-worker-v1';
const columns = ['newsletter','platform','url','description','author','contact_email','contact_type','contact_source','subscribers_public','latest_matching_issue','latest_matching_date','latest_matching_url','matching_issues','observed_posts_30d','matched_by','search_query'];
let saved;
try { saved = new Map(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch { saved = new Map(); }
let results = [], active = null;
const worker = () => (localStorage.getItem(CONFIG) || '').replace(/\/+$/, '');
function notice(message, error=false) { $('notice').textContent = message; $('notice').classList.toggle('error', error); }
function persist() { localStorage.setItem(KEY, JSON.stringify([...saved])); renderSaved(); renderResults(); }
function renderSaved() {
  $('savedCount').textContent = saved.size;
  $('exportBtn').disabled = !saved.size;
  $('savedList').innerHTML = saved.size ? [...saved.values()].map(row => `<div class="savedItem"><div><strong>${esc(row.newsletter)}</strong><small>${esc(row.platform)} · ${esc(row.latest_matching_date)}</small></div><button type="button" data-remove="${esc(row.url)}" aria-label="Remove ${esc(row.newsletter)}">×</button></div>`).join('') : '<p class="muted">No leads selected yet.</p>';
}
function renderResults() {
  $('resultCount').textContent = results.length;
  $('results').classList.toggle('empty', !results.length);
  $('results').innerHTML = results.length ? results.map(row => `<article class="resultCard"><div><span class="pill">${esc(row.platform)}</span><span class="date">${esc(row.latest_matching_date)}</span><h3><a href="${esc(link(row.url))}" target="_blank" rel="noopener">${esc(row.newsletter)} ↗</a></h3><p class="summary">${esc(row.description || '')}</p><div class="issue">Latest match · <a href="${esc(link(row.latest_matching_url))}" target="_blank" rel="noopener">${esc(row.latest_matching_issue)} ↗</a></div><p class="details">${row.contact_email ? `Contact: ${esc(row.contact_email)} (${esc(row.contact_type)})` : 'Contact: not publicly found'} · ${row.subscribers_public ? `Readers: ${esc(row.subscribers_public)}` : 'Readers: not public'}</p></div><button class="select ${saved.has(row.url) ? 'active' : ''}" type="button" data-save="${esc(row.url)}">${saved.has(row.url) ? '✓ Saved' : '+ Save lead'}</button></article>`).join('') : '<div><div class="emptyIcon">⌕</div><h3>Your next leads are here.</h3><p>Run a search to see recently published newsletters.</p></div>';
}
function queryUrl(path, params) { return worker() + path + '?' + new URLSearchParams(params); }
async function json(url, signal) {
  const response = await fetch(url, {signal});
  const body = await response.json();
  if (!response.ok) throw Error(body.error || `HTTP ${response.status}`);
  return body;
}
async function search(event) {
  event.preventDefault();
  if (!worker()) { $('settings').showModal(); notice('Connect your Worker to enable live searches.', true); return; }
  if (active) active.abort();
  active = new AbortController();
  const signal = active.signal, q = $('query').value.trim(), days = $('days').value;
  results = []; renderResults();
  $('searchBtn').disabled = true; $('searchBtn').textContent = 'Searching…';
  $('progress').textContent = 'Discovering publications';
  notice(`Searching “${q}” across public newsletter listings…`);
  try {
    const data = await json(queryUrl('/search', {q, days}), signal);
    const candidates = data.candidates || [];
    if (!candidates.length) {
      const errors = data.diagnostics?.sources?.map(x => x.error).filter(Boolean).join('; ');
      throw Error(`No sites were discovered. ${errors || 'Try another term or inspect the Worker deployment.'}`);
    }
    let checked = 0, noFeed = 0, noMatch = 0, failures = 0;
    const queue = [...candidates];
    async function consume() {
      while (queue.length && !signal.aborted) {
        const candidate = queue.shift();
        try {
          const found = await json(queryUrl('/inspect', {q, days, url:candidate.url, platform:candidate.platform, name:candidate.name, description:candidate.description}), signal);
          if (found.row) {
            found.row.search_query = q;
            results.push(found.row);
            results.sort((a,b) => b.latest_matching_date.localeCompare(a.latest_matching_date));
            renderResults();
          } else if (found.reason === 'no_public_feed') noFeed++;
          else if (found.reason === 'no_recent_match') noMatch++;
          else failures++;
        } catch (error) { if (signal.aborted) break; failures++; }
        checked++;
        $('progress').textContent = `${checked} of ${candidates.length} checked`;
        notice(`${results.length} matching newsletters · ${checked}/${candidates.length} checked`);
      }
    }
    await Promise.all(Array.from({length:Math.min(4, candidates.length)}, consume));
    if (!signal.aborted) notice(`${results.length} newsletters found from ${candidates.length} candidates. ${noFeed} had no readable feed; ${noMatch} had no matching recent issue; ${failures} could not be inspected.`, !results.length && failures > 0);
  } catch (error) {
    if (!signal.aborted) notice(`Search could not complete: ${error.message}. Check the Worker URL and its CORS setting.`, true);
  } finally {
    if (!signal.aborted) { $('searchBtn').disabled = false; $('searchBtn').innerHTML = 'Search <span aria-hidden="true">↗</span>'; $('progress').textContent = ''; active = null; }
  }
}
$('searchForm').addEventListener('submit', search);
$('results').addEventListener('click', event => {
  const button = event.target.closest('[data-save]'); if (!button) return;
  const row = results.find(r => r.url === button.dataset.save); if (!row) return;
  if (saved.has(row.url)) saved.delete(row.url); else saved.set(row.url, row);
  persist();
});
$('savedList').addEventListener('click', event => { const button = event.target.closest('[data-remove]'); if (button) { saved.delete(button.dataset.remove); persist(); } });
$('exportBtn').addEventListener('click', () => {
  if (!saved.size) return;
  const blob = workbook(columns, [...saved.values()]);
  const url = URL.createObjectURL(blob), anchor = document.createElement('a');
  anchor.href = url; anchor.download = `newsletter-leads-${new Date().toISOString().slice(0,10)}.xlsx`;
  document.body.append(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
});
$('settingsBtn').addEventListener('click', () => { $('workerUrl').value = worker(); $('settings').showModal(); });
$('settings').addEventListener('close', () => {
  if ($('settings').returnValue !== 'save') return;
  try {
    const url = new URL($('workerUrl').value.trim());
    if (url.protocol !== 'https:') throw Error();
    localStorage.setItem(CONFIG, url.origin + url.pathname.replace(/\/+$/, ''));
    notice('Connected. Run a search to discover newsletters.');
  } catch { notice('Enter a valid HTTPS Worker URL.', true); }
});
renderSaved(); renderResults();
if (!worker()) notice('First, click Connection and enter your deployed Worker URL.');

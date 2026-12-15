import {workbook} from './xlsx.js';

const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&quot;'}[c]));
const link = value => { try { const u = new URL(value); return u.protocol === 'https:' ? u.href : '#'; } catch { return '#'; } };
const KEY = 'newsletter-scout-saved-v2';
const ACTION_URL = 'https://github.com/OscarMars1011/newsletter-scout/actions/workflows/find-newsletters.yml';
const columns = ['newsletter','platform','url','description','author','contact_email','contact_type','contact_source','subscribers_public','latest_matching_issue','latest_matching_date','latest_matching_url','matching_issues','observed_posts_30d','matched_by','search_query'];
let saved;
try { saved = new Map(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch { saved = new Map(); }
let results = [], active = null;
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
async function latest(signal) {
  const response = await fetch(`./data/latest.json?refresh=${Date.now()}`,{signal,cache:'no-store'});
  if (response.status === 404) throw Error('No published search yet. Run the GitHub Action first.');
  if (!response.ok) throw Error(`Could not load published results (HTTP ${response.status}).`);
  return response.json();
}
function show(data) {
  if (data.status !== 'complete') throw Error(`The Python search reported ${data.status}. Open its GitHub Action logs.`);
  results = (data.results || []).map(row => ({...row,search_query:data.query}));
  renderResults();
  notice(`${results.length} matching newsletters for “${data.query}” (${data.days} days). Select leads to save them locally.`,!results.length);
}
async function search(event) {
  event.preventDefault();
  if (active) active.abort();
  active = new AbortController();
  const signal = active.signal, q = $('query').value.trim(), days = $('days').value;
  const started = Date.now() - 60000;
  window.open(ACTION_URL,'_blank','noopener');
  $('searchBtn').disabled = true; $('searchBtn').textContent = 'Waiting for results…';
  $('progress').textContent = 'Waiting for GitHub Action';
  notice(`In the GitHub tab, click Run workflow, enter “${q}” and ${days} days, then run it. This page will check for its result.`);
  try {
    for (let attempt=0; attempt<60; attempt++) {
      await new Promise(resolve => setTimeout(resolve,15000));
      if (signal.aborted) return;
      let data;
      try { data = await latest(signal); } catch (error) { if (attempt === 59) throw error; else continue; }
      if (data.query === q && Number(data.days) === Number(days) && Date.parse(data.generated_utc) >= started) {
        show(data); return;
      }
    }
    throw Error('No matching result appeared within 15 minutes. Check the GitHub Action, then click Load latest results.');
  } catch (error) {
    if (!signal.aborted) notice(`Search could not complete: ${error.message}`, true);
  } finally {
    if (!signal.aborted) { $('searchBtn').disabled = false; $('searchBtn').innerHTML = 'Open GitHub Action <span aria-hidden="true">↗</span>'; $('progress').textContent = ''; active = null; }
  }
}
async function loadLatest() {
  try {
    const data = await latest(); show(data);
    $('query').value = data.query || '';
    if ([...$('days').options].some(x => x.value === String(data.days))) $('days').value = String(data.days);
  } catch (error) { notice(error.message,true); }
}
$('searchForm').addEventListener('submit', search);
$('loadBtn').addEventListener('click', loadLatest);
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
renderSaved(); renderResults();
notice('Enter a niche, open the GitHub Action, and run it there. This page loads the published results.');

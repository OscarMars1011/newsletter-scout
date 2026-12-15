import {workbook} from './xlsx.js';

const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&quot;'}[c]));
const link = value => { try { const u = new URL(value); return u.protocol === 'https:' ? u.href : '#'; } catch { return '#'; } };
const KEY = 'newsletter-scout-saved-v2';
const TOKEN_KEY = 'newsletter-scout-github-token-session';
const API = 'https://api.github.com/repos/OscarMars1011/newsletter-scout';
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
async function latest(signal, id='latest') {
  const response = await fetch(`./data/${id}.json?refresh=${Date.now()}`,{signal,cache:'no-store'});
  if (response.status === 404) throw Error('No published search yet. Run the GitHub Action first.');
  if (!response.ok) throw Error(`Could not load published results (HTTP ${response.status}).`);
  return response.json();
}
function show(data) {
  if (data.status !== 'complete') {
    const errors = (data.diagnostics?.errors || []).slice(0,3).map(x => x.error).filter(Boolean).join('; ');
    throw Error(`The Python search reported ${data.status}. ${errors || 'Open the GitHub Action logs for details.'}`);
  }
  results = (data.results || []).map(row => ({...row,search_query:data.query}));
  renderResults();
  notice(`${results.length} matching newsletters for “${data.query}” (${data.days} days). Select leads to save them locally.`,!results.length);
}
async function search(event) {
  event.preventDefault();
  const token = sessionStorage.getItem(TOKEN_KEY);
  if (!token) { $('settings').showModal(); notice('Enter your GitHub search token once for this tab.',true); return; }
  if (active) active.abort();
  active = new AbortController();
  const signal = active.signal, q = $('query').value.trim(), days = $('days').value;
  const id = crypto.randomUUID();
  $('searchBtn').disabled = true; $('searchBtn').textContent = 'Waiting for results…';
  $('progress').textContent = 'Starting Python search';
  notice(`Starting the search for “${q}” on GitHub. Keep this tab open.`);
  try {
    const auth = {'Accept':'application/vnd.github+json','Authorization':`Bearer ${token}`};
    const started = await fetch(`${API}/actions/workflows/find-newsletters.yml/dispatches`,{
      method:'POST',headers:{...auth,'Content-Type':'application/json'},signal,
      body:JSON.stringify({ref:'main',inputs:{keyword:q,days:String(days),request_id:id}})
    });
    if (!started.ok) throw Error(`GitHub could not start the Action (HTTP ${started.status}). Check the token's Actions permission.`);
    let runId = null;
    if (started.status !== 204) {
      const dispatched = await started.json().catch(() => ({}));
      runId = dispatched.workflow_run_id || dispatched.workflow_run?.id || dispatched.id || null;
    }
    for (let attempt=0; attempt<90; attempt++) {
      await new Promise(resolve => setTimeout(resolve,10000));
      if (signal.aborted) return;
      let run;
      const endpoint = runId ? `${API}/actions/runs/${runId}` : `${API}/actions/workflows/find-newsletters.yml/runs?event=workflow_dispatch&per_page=40`;
      const statusResponse = await fetch(endpoint,{headers:auth,signal});
      if (!statusResponse.ok) throw Error(`GitHub status returned HTTP ${statusResponse.status}.`);
      const status = await statusResponse.json();
      run = runId ? status : status.workflow_runs?.find(item => item.display_title === `Scout ${id}`);
      $('progress').textContent = `GitHub Action: ${run?.status || 'queued'}`;
      if (run?.status === 'completed') {
        try {
          const data = await latest(signal,id);
          if (data.id === id) { show(data); return; }
        } catch (error) { if (attempt === 89) throw error; }
      }
    }
    throw Error('The result did not appear within 15 minutes. Check the GitHub Action, then click Load latest results.');
  } catch (error) {
    if (!signal.aborted) notice(`Search could not complete: ${error.message}`, true);
  } finally {
    if (!signal.aborted) { $('searchBtn').disabled = false; $('searchBtn').innerHTML = 'Search <span aria-hidden="true">↗</span>'; $('progress').textContent = ''; active = null; }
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
$('settingsBtn').addEventListener('click', () => { $('token').value = sessionStorage.getItem(TOKEN_KEY) || ''; $('settings').showModal(); });
$('settings').addEventListener('close', () => {
  if ($('settings').returnValue !== 'save') return;
  const value = $('token').value.trim();
  if (!value) { notice('Enter a GitHub token to search.',true); return; }
  sessionStorage.setItem(TOKEN_KEY,value);
  $('token').value = '';
  notice('Connected. Search directly from this page.');
});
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
notice('Enter a niche and search here. A one-time GitHub token connects this page to your Python Action.');

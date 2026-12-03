// Plain browser JavaScript. Every mutation is validated again by the backend.
const $ = selector => document.querySelector(selector);
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pretty = value => escapeHTML(JSON.stringify(value, null, 2));
const labels = { AUTO_QUALIFIED: 'Auto-qualified', NEEDS_REVIEW: 'Needs review', APPROVED: 'Approved', REJECTED: 'Rejected', PROCESSING: 'Processing' };
const badge = status => `<span class="badge ${String(status).toLowerCase()}">${escapeHTML(labels[status] || status)}</span>`;
const date = value => new Date(value).toLocaleDateString(undefined, {month:'short', day:'numeric'});
const state = { filter: '', search: '', offset: 0, total: 0, batch: null, processing: false, pause: false, selected: null };
let toastTimer;
function toast(message, error = false) {
  $('#toast').textContent = message; $('#toast').className = 'toast' + (error ? ' error' : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').classList.add('hidden'), error ? 9000 : 5000);
}
async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const result = await response.json().catch(() => ({error:'The server returned an unreadable response.'}));
  if (!response.ok) throw new Error(result.error || 'Request failed (HTTP ' + response.status + ').');
  return result;
}
function params() {
  const p = new URLSearchParams(); if (state.filter) p.set('status', state.filter); if (state.search) p.set('q', state.search); return p;
}
async function loadLeads() {
  const p = params(); p.set('offset', state.offset);
  const data = await api('/api/leads?' + p); state.total = data.total;
  const counts = data.counts;
  $('#stat-total').textContent = Object.values(counts).reduce((a,b) => a + b, 0);
  $('#stat-qualified').textContent = counts.AUTO_QUALIFIED || 0;
  $('#stat-review').textContent = counts.NEEDS_REVIEW || 0;
  $('#stat-approved').textContent = counts.APPROVED || 0;
  $('#lead-count').textContent = data.total + (data.total === 1 ? ' lead' : ' leads');
  $('#lead-list').innerHTML = data.leads.map(lead => `<tr><td><button class="contact-button" data-lead="${escapeHTML(lead.id)}">${escapeHTML(lead.extracted.contact_name || lead.extracted.company_name || lead.extracted.email || 'Unknown contact')}</button><div class="subline">${escapeHTML(lead.extracted.company_name || lead.extracted.email || lead.raw_text.slice(0,60))}</div></td><td>${badge(lead.status)}</td><td>${escapeHTML(lead.extracted.intent.toLowerCase())}</td><td class="muted small">${escapeHTML(date(lead.created_at))}<div class="subline">${escapeHTML(lead.source)}</div></td></tr>`).join('');
  $('#empty').classList.toggle('hidden', data.leads.length > 0);
  $('#empty h3').textContent = state.filter || state.search ? 'No leads match this view' : 'A clear pipeline starts here';
  $('#previous').disabled = state.offset === 0;
  $('#next').disabled = state.offset + 50 >= data.total;
  $('#page-label').textContent = data.total ? `${state.offset + 1}–${state.offset + data.leads.length} of ${data.total}` : '';
  $('#export').href = '/api/export?' + params();
  document.querySelectorAll('.filter').forEach(button => { button.classList.toggle('active', button.dataset.filter === state.filter); button.setAttribute('aria-pressed', String(button.dataset.filter === state.filter)); });
}
document.addEventListener('click', async event => {
  const button = event.target.closest('[data-filter]');
  if (button) { state.filter = button.dataset.filter; state.offset = 0; loadLeads().catch(e => toast(e.message,true)); }
  const leadButton = event.target.closest('[data-lead]');
  if (leadButton) openLead(leadButton.dataset.lead).catch(e => toast(e.message,true));
});
$('#refresh').onclick = () => loadLeads().catch(e => toast(e.message,true));
$('#previous').onclick = () => { state.offset = Math.max(0,state.offset - 50); loadLeads().catch(e => toast(e.message,true)); };
$('#next').onclick = () => { state.offset += 50; loadLeads().catch(e => toast(e.message,true)); };
let searchTimer;
$('#search').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { state.search = $('#search').value.trim(); state.offset = 0; loadLeads().catch(e => toast(e.message,true)); }, 300); };
const samples = [
  {source:'email',text:"fwd: hi!! got your contact from a friend. I'm Neha from Cloudflare (cloudflare.com). our ops team is drowning in manual orders. can we hop on a call this week? budget $8k. - Neha, neha@cloudflare.com"},
  {source:'form',text:'hey do u guys build custom ai agents? we might need one for our clinic soon, let me know pricing. reach me at doc.rahul99@gmail.com'},
  {source:'dm',text:'BUY CHEAP FOLLOWERS NOW CLICK HERE!!!'},
];
document.querySelectorAll('[data-sample]').forEach(button => button.onclick = () => { const sample = samples[Number(button.dataset.sample)]; $('#source').value = sample.source; $('#raw-text').value = sample.text; $('#raw-text').focus(); });
$('#intake-form').onsubmit = async event => {
  event.preventDefault(); const button = $('#submit-lead'); button.disabled = true; button.textContent = 'Extracting & verifying…';
  try {
    const lead = await api('/api/ingest', {source:$('#source').value,raw_text:$('#raw-text').value});
    toast(lead.duplicate ? 'This message already exists. Opening the saved lead.' : 'Lead saved: ' + labels[lead.status]);
    await loadLeads(); await openLead(lead.id);
  } catch (error) { toast(error.message,true); }
  finally { button.disabled = false; button.textContent = 'Process lead'; }
};
function showTab(tab) {
  for (const name of ['single','bulk','api']) { $('#tab-' + name).classList.toggle('active', name === tab); $('#tab-' + name).setAttribute('aria-pressed', String(name === tab)); }
  $('#intake-form').classList.toggle('hidden', tab !== 'single'); $('#bulk-view').classList.toggle('hidden', tab !== 'bulk'); $('#api-view').classList.toggle('hidden', tab !== 'api');
  if (tab === 'bulk') loadBatches().catch(e => toast(e.message,true));
}
for (const name of ['single','bulk','api']) $('#tab-' + name).onclick = () => showTab(name);
$('#api-url').value = location.origin + '/api/ingest';
$('#copy-api').onclick = () => navigator.clipboard.writeText($('#api-url').value).then(() => toast('Endpoint copied.')).catch(() => { $('#api-url').select(); toast('Select and copy the endpoint.'); });

async function loadBatches() {
  const data = await api('/api/batches'); const current = state.batch;
  $('#batch-history').innerHTML = '<option value="">Choose an upload</option>' + data.batches.map(batch => `<option value="${escapeHTML(batch.id)}">${escapeHTML(batch.filename)} · ${escapeHTML(date(batch.created_at))}</option>`).join('');
  if (current) $('#batch-history').value = current;
}
function renderBatch(batch) {
  state.batch = batch.id;
  $('#batch-status').innerHTML = `<p class="small"><strong>${batch.completed} of ${batch.total}</strong> rows complete</p><div class="progress"><progress max="${batch.total}" value="${batch.completed}" aria-label="Batch progress"></progress></div>` + batch.rows.map(row => `<div class="batch-row"><strong>Row ${row.row_number}</strong>${row.lead_id ? `<button class="contact-button small" data-lead="${escapeHTML(row.lead_id)}">View lead</button>` : ''}<span class="${row.error ? 'batch-error' : ''}">${escapeHTML(row.error || row.state.toLowerCase())}</span></div>`).join('');
  $('#batch-resume').classList.toggle('hidden', batch.completed === batch.total || state.processing);
  $('#batch-pause').classList.toggle('hidden', !state.processing);
}
async function runBatch() {
  if (state.processing || !state.batch) return;
  state.processing = true; state.pause = false;
  try {
    let batch = await api('/api/batches/' + state.batch); renderBatch(batch);
    while (!state.pause && batch.completed < batch.total) {
      batch = await api('/api/batches/' + state.batch + '/process', {}); renderBatch(batch); await loadLeads();
      if (batch.completed < batch.total) await new Promise(resolve => setTimeout(resolve, 1200));
    }
    toast(batch.completed === batch.total ? 'Upload processing complete.' : 'Upload paused. You can resume it anytime.');
  } catch (error) { toast(error.message + ' The upload is saved; use Resume processing.', true); }
  finally {
    state.processing = false; $('#batch-pause').classList.add('hidden');
    if (state.batch) api('/api/batches/' + state.batch).then(renderBatch).catch(e => toast(e.message,true));
  }
}
$('#csv-file').onchange = async () => {
  const file = $('#csv-file').files[0]; if (!file) return;
  if (state.processing) { toast('Pause the current upload before adding another.',true); return; }
  if (file.size > 512000 || !file.name.toLowerCase().endsWith('.csv')) { toast('Choose a .csv file smaller than 500 KB.',true); return; }
  $('#csv-file').disabled = true;
  try { const batch = await api('/api/batches', {filename:file.name,csv:await file.text()}); renderBatch(batch); await loadBatches(); await new Promise(resolve => setTimeout(resolve, 1000)); await runBatch(); }
  catch (error) { toast(error.message,true); }
  finally { $('#csv-file').disabled = false; $('#csv-file').value = ''; }
};
$('#batch-resume').onclick = runBatch;
$('#batch-pause').onclick = () => { state.pause = true; $('#batch-pause').textContent = 'Pausing after this row…'; };
$('#batch-history').onchange = async () => {
  if (state.processing) { $('#batch-history').value = state.batch; toast('Pause processing before switching uploads.',true); return; }
  if ($('#batch-history').value) try { renderBatch(await api('/api/batches/' + $('#batch-history').value)); } catch (error) { toast(error.message,true); }
};

document.querySelectorAll('.close-dialog').forEach(button => button.onclick = () => button.closest('dialog').close());
$('#settings-open').onclick = async () => {
  try { const data = await api('/api/settings'); $('#webhook-url').value = data.webhook_url; $('#settings-dialog').showModal(); }
  catch (error) { toast(error.message,true); }
};
$('#settings-form').onsubmit = async event => {
  event.preventDefault(); const button = event.submitter; button.disabled = true;
  try { await api('/api/settings', {webhook_url:$('#webhook-url').value}); $('#settings-dialog').close(); toast('Webhook destination saved. Retry older qualified leads from their details.'); }
  catch (error) { toast(error.message,true); }
  finally { button.disabled = false; }
};
function fieldInput(key, value, type = 'text', wide = false) {
  return `<div class="${wide ? 'wide' : ''}"><label for="edit-${key}">${escapeHTML(key.replace(/_/g,' '))}</label><input id="edit-${key}" data-field="${key}" type="${type}" value="${escapeHTML(value)}" ${state.selected.status !== 'NEEDS_REVIEW' ? 'readonly' : ''}></div>`;
}
async function openLead(id) {
  const lead = await api('/api/leads/' + id); state.selected = lead;
  $('#detail-title').textContent = lead.extracted.contact_name || lead.extracted.company_name || 'Unknown contact';
  const canReview = lead.status === 'NEEDS_REVIEW'; const e = lead.extracted;
  $('#lead-detail').innerHTML = `<div class="detail-header">${badge(lead.status)}<span class="label">${escapeHTML(lead.source)}</span><span class="muted small">${escapeHTML(new Date(lead.created_at).toLocaleString())}</span></div><p class="reason">${escapeHTML(lead.routing_reason)}</p><section class="detail-section"><h3>Original message</h3><div class="raw-message">${escapeHTML(lead.raw_text)}</div></section><form id="review-form"><section class="detail-section"><h3>${canReview ? 'Review & edit extracted details' : 'Extracted details'}</h3><div class="detail-grid">${['contact_name','email','company_name','company_domain','budget'].map(key => fieldInput(key,e[key],key === 'email' ? 'email':'text')).join('')}<div><label for="edit-intent">Intent</label><select id="edit-intent" data-field="intent" ${!canReview ? 'disabled':''}>${['SALES','PARTNERSHIP','SUPPORT','SPAM','UNKNOWN'].map(value => `<option ${value === e.intent ? 'selected':''}>${value}</option>`).join('')}</select></div><div><label for="edit-urgency">Urgency</label><select id="edit-urgency" data-field="urgency" ${!canReview ? 'disabled':''}>${['HIGH','MEDIUM','LOW'].map(value => `<option ${value === e.urgency ? 'selected':''}>${value}</option>`).join('')}</select></div>${fieldInput('confidence_score',e.confidence_score,'number')}${fieldInput('summary',e.summary,'text',true)}</div></section>${canReview ? '<div class="dialog-actions"><button type="submit" name="action" value="reject" class="button danger">Reject lead</button><button type="submit" name="action" value="approve" class="button primary">Approve & deliver</button></div>' : ''}</form><section class="detail-section"><h3>Live verification</h3><pre>${pretty(lead.enrichment)}</pre><p class="muted small">DNS verifies the domain, not ownership or the existence of this individual mailbox.</p></section><section class="detail-section"><h3>Delivery</h3><p class="small">${escapeHTML(lead.webhook_state.replace(/_/g,' ').toLowerCase())} · ${lead.webhook_attempts} attempt(s)</p>${['AUTO_QUALIFIED','APPROVED'].includes(lead.status) && lead.webhook_state !== 'DELIVERED' ? '<button class="button" id="retry-webhook">Retry webhook</button>' : ''}${canReview || (lead.status === 'PROCESSING' && lead.processing_until < Date.now()) ? '<button class="button" id="retry-extraction">Retry AI extraction</button>' : ''}</section><section class="detail-section"><h3>Execution trace</h3>${lead.trace.map(item => `<details class="trace-event"><summary>${escapeHTML(item.step.replace(/_/g,' '))}<time>${escapeHTML(new Date(item.at).toLocaleString())}</time></summary><pre>${pretty(item.details)}</pre></details>`).join('')}</section><details><summary class="small">Full extracted JSON</summary><pre>${pretty(e)}</pre></details>`;
  $('#edit-confidence_score').min = '0'; $('#edit-confidence_score').max = '1'; $('#edit-confidence_score').step = '0.01';
  if (!$('#lead-dialog').open) $('#lead-dialog').showModal();
  $('#review-form').onsubmit = async event => {
    event.preventDefault(); const action = event.submitter.value;
    const extracted = {...lead.extracted};
    document.querySelectorAll('[data-field]').forEach(input => { extracted[input.dataset.field] = input.dataset.field === 'confidence_score' ? Number(input.value) : input.value.trim() || null; });
    extracted.missing_fields = ['contact_name','email','company_name','company_domain','budget'].filter(key => extracted[key] === null);
    await detailAction('/api/leads/' + id + '/review', {action,extracted}, action === 'approve' ? 'Lead approved.' : 'Lead rejected.');
  };
  if ($('#retry-webhook')) $('#retry-webhook').onclick = () => detailAction('/api/leads/' + id + '/retry-webhook', {}, 'Delivery attempt recorded. Check the trace for its result.');
  if ($('#retry-extraction')) $('#retry-extraction').onclick = () => detailAction('/api/leads/' + id + '/retry-extraction', {}, 'Extraction complete.');
}
async function detailAction(path, body, message) {
  const id = state.selected.id;
  $('#lead-dialog').querySelectorAll('button').forEach(button => button.disabled = true);
  try { await api(path, body); toast(message); await loadLeads(); await openLead(id); }
  catch (error) { toast(error.message,true); }
  finally { $('#lead-dialog').querySelectorAll('button').forEach(button => button.disabled = false); }
}
async function initialize() {
  try {
    const health = await api('/api/health'); $('#connection').textContent = 'Pipeline online';
    if (!health.llm_configured) { $('#service-banner').classList.remove('hidden'); $('#service-banner').textContent = 'The AI key has not been configured. Messages will be saved for human review.'; }
    await loadLeads();
  } catch (error) { $('#connection').textContent = 'Connection issue'; toast(error.message,true); }
}
initialize();

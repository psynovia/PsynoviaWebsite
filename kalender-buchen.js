'use strict';
const $ = id => document.getElementById(id);
const local = location.pathname === '/calendar/book';
const gateway = local ? '/api/calendar/guest' : '/.netlify/functions/praxiskalender';
const fragment = new URLSearchParams(location.hash.slice(1)), token = fragment.get('t'), publicToken = fragment.get('p');
const access = token ? 'invite' : publicToken ? 'verify' : 'public';
if (fragment.has('t') || fragment.has('p')) history.replaceState(null, '', location.pathname);
let selected = null, busy = false;
$('testBanner').hidden = !local;

const formats = {
  Video: {
    theme: 'video', label: 'ONLINE · VIDEOTERMIN', name: 'Online-Videotermin',
    instruction: 'Ihr Gespräch findet per Video statt.',
    choice: 'Ich habe verstanden, dass es ein Online-Termin ist.',
    advice: 'Sie erhalten Ihre Terminbestätigung sowie den persönlichen Zugangslink zu Ihrem Videotermin in einer separaten E-Mail innerhalb der nächsten Tage, spätestens vor Ihrem Termin. Sie müssen aktuell nichts weiter tun.'
  },
  Klinik: {
    theme: 'onsite', label: 'VOR ORT · KLINIK', name: 'Vor-Ort-Termin in der Klinik',
    instruction: 'Ihr Gespräch findet persönlich in der Klinik statt.',
    choice: 'Ich habe verstanden, dass es ein Vor-Ort-Termin ist.',
    advice: 'Sie erhalten Ihre Terminbestätigung in einer separaten E-Mail innerhalb der nächsten Tage, spätestens vor Ihrem Termin. Sie müssen aktuell nichts weiter tun.'
  },
  Praxis: {
    theme: 'onsite', label: 'VOR ORT · PRAXIS', name: 'Vor-Ort-Termin in der Praxis',
    instruction: 'Ihr Gespräch findet persönlich in der Praxis statt.',
    choice: 'Ich habe verstanden, dass es ein Vor-Ort-Termin ist.',
    advice: 'Sie erhalten Ihre Terminbestätigung in einer separaten E-Mail innerhalb der nächsten Tage, spätestens vor Ihrem Termin. Sie müssen aktuell nichts weiter tun.'
  }
};
const mixed = {
  theme: 'mixed', label: 'ONLINE ODER PERSÖNLICH VOR ORT',
  instruction: 'Bitte achten Sie auf die Terminart.'
};
function mode(s) {
  return Object.prototype.hasOwnProperty.call(formats, s?.location) ? formats[s.location] : null;
}
function announce(text, error = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', error);
}
async function call(op, extra = {}) {
  const r = await fetch(gateway, {method: 'POST', headers: {'Content-Type':'application/json'}, cache:'no-store', body: JSON.stringify({op, ...extra})});
  const j = await r.json();
  if (!r.ok || j.error || j.detail) throw Error(j.error || j.detail || 'Buchung momentan nicht möglich.');
  return j;
}
function format(s) {
  const start = new Date(s.start_at), end = new Date(s.end_at);
  const day = new Intl.DateTimeFormat('de-DE',{timeZone:'Europe/Berlin',weekday:'long',day:'numeric',month:'long',year:'numeric'}).format(start);
  const f = new Intl.DateTimeFormat('de-DE',{timeZone:'Europe/Berlin',hour:'2-digit',minute:'2-digit'});
  return {title: day + ' · ' + f.format(start) + '–' + f.format(end) + ' Uhr', sub: Math.round((end-start)/60000) + ' Minuten · deutsche Ortszeit'};
}
function panel(id, info) {
  const host = $(id);
  host.className = 'format-panel ' + info.theme;
  const title = document.createElement('strong'), sub = document.createElement('span');
  title.className = 'format-name'; title.textContent = info.label;
  sub.className = 'format-description'; sub.textContent = info.instruction;
  host.replaceChildren(title,sub); host.hidden = false;
}
function clearSelection() {
  selected = null;
  $('selection').hidden = true; $('contact').hidden = true; $('book').hidden = true;
  $('formatConfirm').checked = false;
}
function updateButtons() {
  const info = mode(selected), canConfirm = !!info && $('formatConfirm').checked && !busy;
  $('book').disabled = !canConfirm;
  $('requestButton').disabled = !canConfirm;
  $('formatConfirm').disabled = busy;
  $('refresh').disabled = busy;
  for (const radio of $('slots').querySelectorAll('input[type=radio]')) radio.disabled = busy;
}
function selectSlot(s) {
  const info = mode(s);
  if (!info || busy) return;
  selected = s;
  panel('selectedFormat',info);
  $('selectedDate').textContent = format(s).title;
  $('formatConfirmText').textContent = info.choice;
  $('formatConfirm').checked = false;
  $('selection').hidden = false;
  $('book').textContent = info.name + ' verbindlich buchen';
  $('book').dataset.format = info.theme;
  $('requestButton').textContent = 'Bestätigungslink für ' + info.name + ' anfordern';
  $('requestButton').dataset.format = info.theme;
  $('book').hidden = access === 'public';
  $('contact').hidden = access !== 'public';
  updateButtons();
}
function finish(j) {
  $('slots').replaceChildren(); clearSelection(); $('refresh').hidden = true; $('orientation').hidden = true;
  $('receiptPanel').hidden = true;
  const cancelled = j.status === 'cancelled';
  const info = mode(j.slot);
  $('title').textContent = cancelled ? 'Termin storniert' : info ? 'Ihr ' + info.name + ' ist gebucht' : 'Ihr Termin ist gebucht';
  $('subtitle').textContent = cancelled ? 'Bitte wenden Sie sich für einen neuen Termin an die Praxis.' : 'Vielen Dank. Ihre Buchung ist verbindlich bestätigt.';
  if (!cancelled) {
    $('receiptPanel').hidden = false;
    $('receiptFormat').hidden = !info;
    if (info) panel('receiptFormat',info);
    $('receiptDate').textContent = format(j.slot).title + ' · ' + format(j.slot).sub;
    $('receiptAdvice').textContent = info ? info.advice : 'Bitte klären Sie die Terminart mit der Praxis.';
    $('receiptAdvice').hidden = !$('receiptAdvice').textContent;
  }
  announce(cancelled ? 'Dieser Termin ist nicht mehr aktiv.' : local ? 'Testbuchung erfolgreich.' : 'Ihre Buchungsbestätigung: ' + j.receipt);
  $('title').focus({preventScroll:true});
  window.scrollTo({top:0,behavior:'auto'});
}
function draw(slots) {
  clearSelection(); $('receiptPanel').hidden = true; $('slots').replaceChildren();
  const valid = slots.filter(s => mode(s)).sort((a,b) => Date.parse(a.start_at) - Date.parse(b.start_at));
  if (!valid.length) {
    $('orientation').hidden = true;
    announce(slots.length ? 'Bitte klären Sie die Terminart direkt mit der Praxis.' : 'Momentan ist kein angebotener Termin mehr frei. Bitte wenden Sie sich an die Praxis.');
    return;
  }
  const same = valid.every(s => s.location === valid[0].location);
  const info = same ? mode(valid[0]) : mixed;
  $('title').textContent = same ? valid[0].location === 'Video' ? 'Wählen Sie Ihren Online-Videotermin' : 'Wählen Sie Ihren Vor-Ort-Termin' : 'Wählen Sie Ihren Termin';
  $('subtitle').textContent = 'Bitte wählen Sie einen der verfügbaren Termine aus.';
  panel('orientation',info);
  for (const s of valid) {
    const m = mode(s), lab = document.createElement('label'), radio = document.createElement('input');
    lab.className = 'slot ' + m.theme;
    radio.type = 'radio'; radio.name = 'slot'; radio.value = s.id;
    radio.addEventListener('change', () => selectSlot(s));
    const d = document.createElement('div'), tag = document.createElement('strong'), b = document.createElement('span'), sm = document.createElement('small');
    d.className = 'slot-content'; tag.className = 'slot-mode'; tag.textContent = m.label;
    b.className = 'slot-date'; b.textContent = format(s).title;
    sm.textContent = format(s).sub;
    d.append(tag,b,sm); lab.append(radio,d); $('slots').append(lab);
  }
  announce('');
}
async function load() {
  if (busy) return;
  busy = true; clearSelection(); $('slots').replaceChildren(); $('orientation').hidden = true; $('receiptPanel').hidden = true;
  $('title').textContent = 'Wählen Sie Ihren Termin';
  $('subtitle').textContent = 'Hier sehen Sie Ihre verfügbaren Terminvorschläge.';
  announce('Termine werden geladen …'); updateButtons();
  try {
    let j;
    if (access === 'invite') {
      j = await call('invite_list',{token});
      if (['booked','cancelled'].includes(j.status)) { finish(j); return; }
      draw(j.slots); $('refresh').hidden = false;
    } else if (access === 'verify') {
      j = await call('public_get',{token:publicToken});
      if (['booked','cancelled'].includes(j.status)) { finish(j); return; }
      if (j.status !== 'verify' || !mode(j.slot)) throw Error('Bestätigung ungültig. Bitte wenden Sie sich an die Praxis.');
      $('title').textContent = mode(j.slot).name + ' bestätigen';
      $('subtitle').textContent = 'Ihre E-Mail-Adresse wurde verifiziert. Bitte bestätigen Sie die Terminart und die Buchung.';
      announce('');
      busy = false; selectSlot(j.slot);
    } else {
      if (local) { announce('Öffentliche E-Mail-Buchung ist nur nach Cloud-Einrichtung verfügbar. Öffnen Sie einen lokalen Test-Einladungslink.'); return; }
      j = await call('public_list');
      if (!j.enabled) { announce('Die öffentliche Online-Terminbuchung ist noch nicht freigeschaltet.'); return; }
      draw(j.slots); $('refresh').hidden = false;
    }
  } catch (e) { announce(e.message,true); $('refresh').hidden = false; }
  finally { busy = false; updateButtons(); }
}
$('title').tabIndex = -1;
$('formatConfirm').addEventListener('change',updateButtons);
$('book').addEventListener('click',async () => {
  if (busy || !mode(selected) || !$('formatConfirm').checked) return;
  busy = true; updateButtons();
  try {
    const j = access === 'invite' ? await call('invite_book',{token,slot_id:selected.id}) : await call('public_confirm',{token:publicToken});
    if (['booked','cancelled'].includes(j.status)) finish(j);
    else throw Error('Buchung konnte nicht bestätigt werden.');
  } catch (e) { announce(e.message,true); $('refresh').hidden = false; }
  finally { busy = false; updateButtons(); }
});
$('contact').addEventListener('submit',async e => {
  e.preventDefault();
  if (busy || !mode(selected) || !$('formatConfirm').checked) return;
  busy = true; updateButtons();
  try {
    const f = new FormData(e.target), info = mode(selected);
    const j = await call('public_request',{slot_id:selected.id,name:String(f.get('name')),email:String(f.get('email')),accept:f.get('accept')==='on'});
    if (j.status !== 'email_sent') throw Error('Bestätigungsmail nicht versendet.');
    e.target.reset(); $('slots').replaceChildren(); clearSelection(); $('refresh').hidden = true;
    $('title').textContent = 'Bitte prüfen Sie Ihre E-Mails';
    $('subtitle').textContent = 'Öffnen Sie den persönlichen Bestätigungslink innerhalb von 20 Minuten. Erst dann ist der Termin gebucht.';
    panel('orientation',info);
    announce('Die Bestätigungsmail wurde zum Versand angenommen.');
  } catch (err) { announce(err.message,true); }
  finally { busy = false; updateButtons(); }
});
$('refresh').addEventListener('click',load);
load();

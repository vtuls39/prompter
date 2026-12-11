'use strict';
/* Prompter — een teleprompter die met je stem meeloopt en audio opneemt.
   Geen server, geen account, geen abonnement. Alles draait in de browser. */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

/* ================= instellingen ================= */
const VERSIE = '2026-12-11.7';   // ophogen bij elke publicatie: staat in Instellingen en in de diagnose
const KEY_SET = 'prompter.settings', KEY_SCRIPT = 'prompter.script';
const DEFAULTS = {
  fontSize: innerWidth < 600 ? 32 : 48, width: innerWidth < 600 ? 100 : 80, readPos: 30, highlight: '#ffd400', mirror: false,
  lang: 'nl-NL', mode: 'speech', wpm: 140, countdown: 3, split: 'sentence',
  record: true, micId: '', noiseSuppression: false, showHeard: true, engine: 'auto',
};
let S = (() => {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY_SET) || '{}') }; }
  catch { return { ...DEFAULTS }; }
})();
function saveSettings() { localStorage.setItem(KEY_SET, JSON.stringify(S)); applySettings(); }
function applySettings() {
  const r = document.documentElement.style;
  r.setProperty('--fs', S.fontSize + 'px');
  r.setProperty('--w', S.width + '%');
  r.setProperty('--readn', S.readPos);
  r.setProperty('--hl', S.highlight);
  document.body.classList.toggle('mirror', S.mirror);
  $('#btnMirror').classList.toggle('on', S.mirror);
  $('#btnRec').classList.toggle('on', S.record);
  $('#selMode').value = S.mode;
  updateInfo();
}

/* ================= toestand ================= */
let blocks = [], words = [], lines = [], sections = [];
let pos = -1;          // index van het laatst uitgesproken woord
let committed = -1;    // positie volgens definitieve (final) herkenning
let curLine = -1;
let state = 'idle';    // idle | countdown | running | paused
let scriptName = '', scriptText = '', fileHandle = null, fileMod = 0;

/* ================= markdown → blokken ================= */
const BOLD_OPEN = '\u0001', BOLD_CLOSE = '\u0002';
function stripInline(t, keepBold) {
  t = t
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')            // afbeeldingen
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')         // links
    .replace(/`([^`]*)`/g, '$1');
  t = keepBold
    ? t.replace(/\*\*(.+?)\*\*/g, BOLD_OPEN + '$1' + BOLD_CLOSE).replace(/__(.+?)__/g, BOLD_OPEN + '$1' + BOLD_CLOSE)
    : t.replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1');
  return t
    .replace(/(^|[\s(])\*(\S(?:.*?\S)?)\*(?=[\s).,!?:;]|$)/g, '$1$2') // *cursief*
    .replace(/(^|[\s(])_(\S(?:.*?\S)?)_(?=[\s).,!?:;]|$)/g, '$1$2')   // _cursief_
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/\\([\\`*_{}[\]()#+\-.!])/g, '$1')
    .trim();
}

const keepLines = m => m.replace(/[^\n]/g, '');
function parseMarkdown(md) {
  md = md.replace(/\r\n?/g, '\n')
    .replace(/^﻿/, '')
    .replace(/^---\n[\s\S]*?\n---\n/, keepLines)     // front matter
    .replace(/<!--[\s\S]*?-->/g, keepLines);         // verborgen commentaar (regelnummers blijven kloppen)
  const out = [];
  let para = null, inCode = false;
  const flush = () => { if (para) { out.push(para); para = null; } };
  const srcLines = md.split('\n');
  for (let ln = 0; ln < srcLines.length; ln++) {
    const raw = srcLines[ln];
    const line = raw.replace(/\s+$/, '').replace(/\s*\\$/, '');   // markdown-regeleinde "\" weg
    let m;
    if (/^\s*(```|~~~)/.test(line)) { flush(); inCode = !inCode; continue; }
    if (inCode) continue;
    if (!line.trim()) { flush(); continue; }
    if ((m = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/))) {
      flush(); out.push({ type: 'heading', level: m[1].length, text: stripInline(m[2]) }); continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); out.push({ type: 'break' }); continue; }
    // een regel die helemaal *cursief* of **vet** is = een kopje (bv. *Hook* of **1. Eerste punt**)
    if ((m = line.match(/^\s*(\*\*|__|\*|_)([^*_]+?)\1\s*:?\s*$/))) {
      flush(); out.push({ type: 'heading', level: 2, text: stripInline(m[2]) }); continue;
    }
    // een regel helemaal tussen haakjes = regie-aanwijzing, bv. (pauze) of [b-roll]
    if ((m = line.match(/^\s*[([]([^()[\]]+)[)\]]\s*$/))) {
      flush(); out.push({ type: 'note', text: m[1].trim(), closed: true }); continue;
    }
    if ((m = line.match(/^\s*>\s?(.*)$/))) {
      flush();
      const prev = out[out.length - 1];
      const txt = stripInline(m[1]);
      if (prev && prev.type === 'note' && !prev.closed) prev.text += ' ' + txt;
      else out.push({ type: 'note', text: txt });
      continue;
    }
    if ((m = line.match(/^\s*(?:[-*+]|\d+[.)])\s+(.*)$/))) {
      flush(); out.push({ type: 'para', lines: [m[1]], src: [ln] }); continue;
    }
    if (!para) para = { type: 'para', lines: [], src: [] };
    para.lines.push(line.trim());
    para.src.push(ln);
  }
  flush();
  return out;
}

function splitSentences(text) {
  // splits alleen op witruimte ná . ! ? … (zodat 3.5 of 12.000 heel blijft)
  return text.split(/(?<=[.!?…]["'”’)\]*_]*)\s+(?=\S)/).map(s => s.trim()).filter(Boolean);
}

/* ================= woorden normaliseren ================= */
const NUMS = {
  nul: '0', een: '1', twee: '2', drie: '3', vier: '4', vijf: '5', zes: '6', zeven: '7', acht: '8', negen: '9',
  tien: '10', elf: '11', twaalf: '12', twintig: '20', honderd: '100', duizend: '1000',
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9',
  ten: '10', eleven: '11', twelve: '12', twenty: '20', hundred: '100', thousand: '1000',
};
function norm(w) {
  const n = w.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]/gu, '');
  return NUMS[n] || n;
}
function tokens(text) { return text.split(/\s+/).map(norm).filter(Boolean); }

function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < best) best = cur[j];
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
function commonRun(a, b) {   // langste gemeenschappelijke reeks letters ("spreekt" ~ "verspreek" → 6)
  let best = 0;
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) {
    let k = 0; while (a[i + k] && a[i + k] === b[j + k]) k++;
    if (k > best) best = k;
  }
  return best;
}
function similar(a, b) {
  if (a === b) return true;
  const m = Math.max(a.length, b.length);
  if (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a))) return true;
  // deel van een samengesteld woord: "spreek" in "verspreek", "bestand" in "markdownbestand"
  if (Math.min(a.length, b.length) >= 6 && commonRun(a, b) >= Math.max(6, Math.ceil(Math.min(a.length, b.length) * 2 / 3))) return true;
  if (m >= 5) return lev(a, b, 2) <= (m >= 8 ? 2 : 1);
  return false;
}

/* ================= stem volgen ================= */
/* Loopt de gesproken woorden af en schuift de positie vooruit in het script.
   Kleine verspreking of overgeslagen woorden worden opgevangen (lookahead).
   Sla je een stuk over of begin je een zin opnieuw, dan zoekt resync de plek op. */
function follow(from, spoken, allowBack = true) {
  let p = from, lastHit = -1;
  for (let i = 0; i < spoken.length; i++) {
    const w = spoken[i];
    const look = w.length <= 3 ? 2 : 6;
    for (let k = 1; k <= look && p + k < words.length; k++) {
      if (similar(w, words[p + k].norm)) {
        if (k > 3 && w.length < 5) break;   // korte woorden mogen niet ver springen
        // een kort woord ("je") mag niet het begin van een nieuwe regel overslaan
        if (k > 1 && w.length <= 3 && p >= 0 && words[p + k].line !== words[p].line) break;
        p += k; lastHit = i; break;
      }
    }
  }
  if (spoken.length - 1 - lastHit >= 3) {
    const r = resync(p, spoken.slice(-5), allowBack);
    if (r !== null) p = r;
  }
  return p;
}
/* Even stil na een bijna uitgesproken regel? Dan de regel afronden. Een laatste woord dat de herkenning
   verkeerd verstaat ("markdown-bestand" → "markt anders stand") hield de markering anders vast tot je
   aan de volgende zin begon. */
const PAUZE_MS = 700;
let pauseTimer = 0;
function heardSpeech(isFinal) {
  clearTimeout(pauseTimer);
  if (isFinal) finishLineOnPause(true); else pauseTimer = setTimeout(finishLineOnPause, PAUZE_MS);
}
function finishLineOnPause(onFinal) {
  if (state !== 'running' || pos < 0 || pos >= words.length - 1) return;
  const li = words[pos].line;
  if (words[pos + 1].line !== li) return;                 // regel is al af
  let end = pos;
  while (end + 1 < words.length && words[end + 1].line === li) end++;
  const left = end - pos, said = pos - lines[li].wordStart + 1;
  const total = said + left;
  if (left > 2 || said < 1 || (said < left && total > 3)) return;   // nog te veel over: gewoon wachten
  logDiag('regel afgerond', `${left} woord(en) niet herkend`);
  // al gehoorde woorden van deze uiting tellen niet mee als 'opnieuw beginnen' (herkenning herhaalt ze)
  afgerond = { li, t: performance.now(), skip: onFinal === true ? 0 : heardCount };
  committed = Math.max(committed, end);
  setPos(end);
}
/* Afronden na een pauze is een gok: begin je daarna die zin opnieuw (verspreking), dan gaan we terug. */
let afgerond = null, heardCount = 0;
function matchCount(toks, from, n) {
  let c = 0;
  for (const t of toks) for (let j = from; j < from + n && j < words.length; j++) if (similar(t, words[j].norm)) { c++; break; }
  return c;
}
function maybeRestartLine(text, isFinal) {
  if (!afgerond) return;
  const skip = afgerond.skip;
  if (isFinal) afgerond.skip = 0;                       // volgende uiting begint weer bij 0
  const li = afgerond.li, next = lines[li + 1];
  if (performance.now() - afgerond.t > 10000 || curLine !== li + 1 || !next || pos >= next.wordStart) { afgerond = null; return; }
  const toks = tokens(text).slice(skip, skip + 4);
  if (toks.length < 2) return;
  const start = lines[li].wordStart;
  const oud = matchCount(toks, start, 6), nieuw = matchCount(toks, next.wordStart, 6);
  const begint = similar(toks[0], words[start].norm) || (words[start + 1] && similar(toks[0], words[start + 1].norm));
  if (begint && oud >= 2 && oud > nieuw) {
    logDiag('regel opnieuw', `${li}: ${lines[li].text.slice(0, 40)}`);
    afgerond = null;
    committed = start - 1; lastFinal = '';
    setPos(committed);
    const seg = recLog[recLog.length - 1];
    if (recorder && seg && seg.li === li) seg.restart = true;   // ondertitel op de nieuwe poging
  } else if (nieuw >= 2) afgerond = null;
}
function seqMatch(arr, s) {
  return arr.every((w, j) => s + j < words.length && s + j >= 0 && similar(w, words[s + j].norm));
}
function resync(from, tail, allowBack) {
  const t3 = tail.slice(-3);
  if (t3.length === 3 && t3.join('').length >= 9) {          // vooruit: 3 woorden op rij
    const end = Math.min(words.length - 3, from + 200);
    for (let s = from + 1; s <= end; s++) if (seqMatch(t3, s)) return s + 2;
  }
  if (allowBack && tail.length >= 5 && tail.join('').length >= 15) { // terug (zin opnieuw): 5 woorden op rij
    for (let s = from - 4; s >= Math.max(0, from - 80); s--) if (seqMatch(tail, s)) return s + 4;
  }
  return null;
}

let recog = null, recogWanted = false, lastFinal = '', heardTimer = 0;
let recogLive = false, recogLastStart = 0, recogFails = 0, watchdog = 0, recogHeardAt = 0, deafWarned = false;
let SR = window.SpeechRecognition || window.webkitSpeechRecognition;

/* Diagnoselog: wat de spraakherkenning deed (komt mee met elke take, te downloaden als .txt) */
let diag = [];
function logDiag(type, detail = '') {
  diag.push({ t: recorder ? recTime() : 0, type, detail: String(detail).slice(0, 120) });
  if (diag.length > 2000) diag.shift();
}
function setMicState(st, msg) {
  const el = $('#micState');
  el.hidden = st === 'uit';
  el.className = st;
  el.textContent = { live: '🎙', herstart: '↻', fout: '⚠' }[st] || '';
  el.title = msg || { live: 'Luistert', herstart: 'Spraakherkenning start opnieuw…', fout: 'Spraakherkenning werkt niet' }[st] || '';
}

/* Android (en soms Chrome op desktop) stopt de herkenning na elke zin of stilte. We starten dan steeds
   een nieuwe sessie; lukt dat niet meteen (microfoon nog bezet), dan proberen we het opnieuw, en een
   waakhond let erop dat er altijd geluisterd wordt zolang de prompter loopt. */
function spawnRecog() {
  if (!recogWanted) return;
  if (recog) { recog.onstart = recog.onend = recog.onerror = recog.onresult = null; try { recog.abort(); } catch {} }
  const r = new SR();
  r.lang = S.lang;
  r.continuous = true;
  r.interimResults = true;
  r.maxAlternatives = 1;
  r.onstart = () => { if (r !== recog) return; recogLive = true; recogFails = 0; setMicState('live'); logDiag('luistert'); };
  r.onresult = e => {
    if (r !== recog) return;
    recogLive = true; recogHeardAt = performance.now(); onSpeech(e);
    heardSpeech(e.results[e.results.length - 1].isFinal);
  };
  r.onerror = e => {
    if (r !== recog) return;
    logDiag('fout', e.error);
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      recogWanted = false; setMicState('fout', 'Geen toegang tot de microfoon');
      toast('Geen toegang tot de microfoon voor spraakherkenning.', 5000);
    } else if (e.error === 'network') {
      toast('Spraakherkenning heeft een internetverbinding nodig.', 5000);
    } else if (e.error === 'audio-capture') {
      setMicState('herstart', 'Microfoon even bezet, probeert opnieuw…');
    }
  };
  r.onend = () => {
    if (r !== recog) return;
    recogLive = false; lastFinal = '';
    logDiag('gestopt');
    if (recogWanted) { setMicState('herstart'); setTimeout(spawnRecog, 250); }
  };
  recog = r; lastFinal = '';
  recogLastStart = performance.now();
  try { r.start(); }
  catch (err) {
    recogFails++;
    logDiag('start mislukt', err.name || err.message);
    setMicState('herstart');
    setTimeout(spawnRecog, Math.min(2000, 300 * recogFails));
  }
}
/* ===== eigen spraakherkenning (Vosk, draait lokaal) =====
   Android geeft de microfoon maar aan één afnemer: neemt de app op, dan hoort Google's herkenning niets.
   De eigen herkenner luistert naar hetzelfde microfoonsignaal als de opname, en werkt ook zonder internet. */
const MOBIEL = /Android|iPhone|iPad/i.test(navigator.userAgent);
function useLocal() {
  if (S.engine === 'eigen') return true;
  if (S.engine !== 'auto' || !/^nl/i.test(S.lang)) return false;   // eigen model is alleen Nederlands
  return !SR || (S.record && MOBIEL);
}
let voskModel = null, local = null;
function loadVosk() {
  if (!voskModel) voskModel = (async () => {
    setMicState('herstart', 'Spraakmodel laden…');
    logDiag('model laden');
    const t0 = performance.now();
    const slow = setTimeout(() => toast('Spraakmodel laden (eenmalig ca. 40 MB)…', 8000), 1500);
    try {
      if (!window.Vosk) await new Promise((res, rej) => {
        const sc = document.createElement('script');
        sc.src = 'vosk/vosk.js'; sc.onload = res; sc.onerror = () => rej(new Error('vosk.js niet geladen'));
        document.head.append(sc);
      });
      const m = await Vosk.createModel(new URL('vosk/model-nl.tar.gz', location.href).href);
      logDiag('model klaar', ((performance.now() - t0) / 1000).toFixed(1) + ' s');
      return m;
    } catch (e) {
      voskModel = null;
      throw e;
    } finally { clearTimeout(slow); }
  })();
  return voskModel;
}
async function startLocal() {
  const mine = local = { stream: null, own: false, ctx: null, rec: null };
  let model;
  try { model = await loadVosk(); }
  catch (e) {
    logDiag('fout', 'model: ' + (e && e.message || e));
    setMicState('fout', 'Spraakmodel kon niet laden');
    toast('Eigen spraakherkenning kon niet laden. Controleer je internet (alleen de eerste keer nodig).', 6000);
    return;
  }
  if (local !== mine || !recogWanted) return;
  try {
    if (recStream) mine.stream = recStream;
    else { mine.stream = await getMicStream(); mine.own = true; }
  } catch (e) { setMicState('fout', 'Geen microfoon'); toast('Microfoon niet beschikbaar: ' + e.message, 5000); return; }
  if (local !== mine || !recogWanted) { if (mine.own) mine.stream.getTracks().forEach(t => t.stop()); return; }
  const ctx = mine.ctx = new (window.AudioContext || window.webkitAudioContext)();
  const rec = mine.rec = new model.KaldiRecognizer(ctx.sampleRate);
  let lastPartial = '';
  const feed = (text, isFinal) => {
    if (local !== mine || !text) return;
    if (!isFinal) { if (text === lastPartial) return; lastPartial = text; logDiag('voorlopig', text.split(' ').slice(-6).join(' ')); }
    else lastPartial = '';
    recogLive = true;
    const r = [{ transcript: text }]; r.isFinal = isFinal;
    lastFinal = '';                       // Vosk herhaalt eerdere zinnen niet
    onSpeech({ resultIndex: 0, results: [r] });
    lastFinal = '';
    heardSpeech(isFinal);
  };
  rec.on('partialresult', m => feed(m.result.partial, false));
  rec.on('result', m => feed(m.result.text, true));
  rec.on('error', m => logDiag('fout', 'vosk: ' + m.error));
  const src = ctx.createMediaStreamSource(mine.stream);
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const mute = ctx.createGain(); mute.gain.value = 0;
  proc.onaudioprocess = ev => { if (local === mine) rec.acceptWaveform(ev.inputBuffer); };
  src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  recogLive = true;
  setMicState('live', 'Luistert (eigen herkenning)');
  logDiag('luistert', 'eigen herkenning · ' + ctx.sampleRate + ' Hz');
}
function stopLocal() {
  const l = local; local = null;
  if (!l) return;
  try { l.rec && l.rec.remove(); } catch {}
  if (l.ctx) l.ctx.close().catch(() => {});
  if (l.own && l.stream) l.stream.getTracks().forEach(t => t.stop());
}

function startSpeech() {
  if (useLocal()) {
    stopSpeech();
    recogWanted = true;
    logDiag('stemvolgen aan', `versie ${VERSIE} · eigen herkenning · opname ${S.record ? 'aan' : 'uit'} · ${navigator.userAgent}`);
    if (!/^nl/i.test(S.lang)) toast('Let op: de eigen herkenning kent alleen Nederlands.', 5000);
    startLocal();
    return;
  }
  if (!SR) {
    toast('Deze browser kan geen spraak herkennen. Gebruik Chrome, Edge of Safari — of kies "Vast tempo"/"Handmatig".', 6000);
    return;
  }
  stopSpeech();
  recogWanted = true; recogFails = 0;
  logDiag('stemvolgen aan', `versie ${VERSIE} · Google · ${S.lang} · opname ${S.record ? 'aan' : 'uit'} · ${navigator.userAgent}`);
  spawnRecog();
  recogHeardAt = performance.now();
  watchdog = setInterval(() => {
    // Hoort Google niets terwijl wij opnemen? Dan pakt de opname waarschijnlijk de microfoon af (Android).
    if (recogWanted && recorder && !deafWarned && performance.now() - recogHeardAt > 12000) {
      deafWarned = true; logDiag('google hoort niets');
      setMicState('fout', 'Spraakherkenning hoort niets');
      toast('De spraakherkenning hoort niets terwijl je opneemt. Kies in ⚙ Instellingen → Spraakherkenning: "Eigen".', 9000);
    }
    if (recogWanted && !recogLive && performance.now() - recogLastStart > 3000) { logDiag('waakhond herstart'); spawnRecog(); }
  }, 1000);
}
function stopSpeech() {
  recogWanted = false; recogLive = false;
  clearTimeout(pauseTimer);
  stopLocal();
  clearInterval(watchdog);
  if (recog) { recog.onstart = recog.onend = recog.onerror = recog.onresult = null; try { recog.abort(); } catch {} recog = null; }
  setMicState('uit');
}
function onSpeech(e) {
  const evText = Array.from(e.results).slice(e.resultIndex).map(r => r[0].transcript).join(' ');
  const evFinal = e.results[e.results.length - 1].isFinal;
  if (afgerond) maybeRestartLine(evText, evFinal);
  heardCount = evFinal ? 0 : tokens(evText).length;
  let interim = '';
  const before = committed;
  for (let i = e.resultIndex; i < e.results.length; i++) {
    const r = e.results[i];
    let txt = r[0].transcript;
    if (r.isFinal) {
      logDiag('definitief', txt);
      // Android herhaalt soms de vorige zin in een nieuw resultaat: alleen het nieuwe deel verwerken
      if (lastFinal && txt.startsWith(lastFinal)) txt = txt.slice(lastFinal.length);
      lastFinal = r[0].transcript;
      committed = follow(committed, tokens(txt));
    } else interim += ' ' + txt;
  }
  if (lastFinal && interim.trim().startsWith(lastFinal)) interim = interim.trim().slice(lastFinal.length);
  let p = interim.trim() ? follow(committed, tokens(interim), false) : committed;
  // Voorlopige herkenning wordt vaak nog bijgesteld. Daardoor sprong de markering soms heen en weer.
  // Terug mag nu alleen als een definitief resultaat duidelijk een zin herhaalt.
  if (committed >= before) p = Math.max(p, pos);
  setPos(p);
  if (S.showHeard) {
    const h = $('#heard');
    h.textContent = '🎙 ' + (interim.trim() || e.results[e.results.length - 1][0].transcript).trim().split(/\s+/).slice(-10).join(' ');
    h.classList.add('show');
    clearTimeout(heardTimer);
    heardTimer = setTimeout(() => h.classList.remove('show'), 2500);
  }
}

/* vast tempo */
let autoTimer = null;
function startAuto() {
  stopAuto();
  autoTimer = setInterval(() => {
    if (committed >= words.length - 1) return;
    committed++; setPos(committed);
  }, 60000 / S.wpm);
}
function stopAuto() { clearInterval(autoTimer); autoTimer = null; }

function startFollower() { if (S.mode === 'speech') startSpeech(); else if (S.mode === 'auto') startAuto(); }
function stopFollower() { stopSpeech(); stopAuto(); }

/* ================= weergave ================= */
function render(keepLine) {
  const inner = $('#inner');
  inner.innerHTML = '';
  words = []; lines = []; sections = [];
  let section = -1;
  const lineEl = (text, parent, src) => {
    const el = document.createElement('div');
    el.className = 'line';
    const li = lines.length;
    const line = { el, wordStart: words.length, section, text: '', src };
    let emph = false;
    const plain = [];
    for (let tok of stripInline(text, true).split(/\s+/).filter(Boolean)) {
      const opens = tok.includes(BOLD_OPEN), closes = tok.includes(BOLD_CLOSE);
      tok = tok.replace(/[\u0001\u0002]/g, '');
      if (!tok) { if (opens) emph = true; if (closes) emph = false; continue; }
      const isEm = emph || opens;
      const span = document.createElement('span');
      span.textContent = tok;
      if (isEm) span.className = 'em';
      const n = norm(tok);
      if (n) {
        span.classList.add('w');
        span.dataset.i = words.length;
        words.push({ norm: n, line: li, el: span });
      }
      el.append(span, ' ');
      plain.push(tok);
      if (opens && !closes) emph = true;
      if (closes) emph = false;
    }
    line.wordEnd = words.length;
    line.text = plain.join(' ');
    if (line.wordEnd > line.wordStart) { el.dataset.line = li; lines.push(line); }
    else el.className = 'untracked';
    parent.append(el);
  };
  for (const b of blocks) {
    if (b.type === 'heading') {
      sections.push({ title: b.text });
      section = sections.length - 1;
      const el = document.createElement('div');
      el.className = 'heading'; el.textContent = b.text;
      inner.append(el);
    } else if (b.type === 'note') {
      const el = document.createElement('div');
      el.className = 'note'; el.textContent = b.text;
      inner.append(el);
    } else if (b.type === 'break') {
      const el = document.createElement('div');
      el.className = 'break'; inner.append(el);
    } else {
      const p = document.createElement('div');
      p.className = 'para';
      const src = S.split === 'sentence' ? splitSentences(b.lines.join(' ')) : b.lines;
      if (S.split === 'sentence') src.forEach(t => lineEl(t, p, b.src));
      else src.forEach((t, j) => lineEl(t, p, [b.src[j]]));
      inner.append(p);
    }
  }
  const end = document.createElement('div');
  end.className = 'done-mark'; end.textContent = '— einde —';
  inner.append(end);

  pos = -1; curLine = -1;
  const li = Math.min(Math.max(keepLine ?? 0, 0), lines.length - 1);
  committed = lines.length ? lines[li].wordStart - 1 : -1;
  setPos(committed, true);
  $('#welcome').hidden = words.length > 0 || !!scriptText;
  updateInfo();
}

function setPos(p, force) {
  if (!words.length) return;
  p = Math.max(-1, Math.min(words.length - 1, p));
  const prev = pos;
  if (p !== pos) {
    const lo = Math.min(p, pos) + 1, hi = Math.max(p, pos);
    for (let i = lo; i <= hi; i++) words[i].el.classList.toggle('said', i <= p);
    pos = p;
  }
  const li = p >= words.length - 1 ? lines.length - 1 : words[p + 1].line;
  if (p > prev) noteSaid(prev + 1, p);
  setLine(li, force);
  if (p > prev) noteSaid(prev + 1, p);
  $('#progress > div').style.width = ((pos + 1) / words.length * 100) + '%';
}
function setLine(li, force) {
  if (li === curLine && !force) return;
  curLine = li;
  lines.forEach((l, i) => {
    l.el.classList.toggle('current', i === li);
    l.el.classList.toggle('past', i < li);
  });
  scrollToLine(li, force);
  logLine(li);
  if (state === 'running') logDiag('regel', `${li}: ${lines[li] ? lines[li].text.slice(0, 50) : ''}`);
}
function scrollToLine(li, instant) {
  const l = lines[li]; if (!l) return;
  const stage = $('#stage');
  const top = stage.scrollTop + l.el.getBoundingClientRect().top - stage.getBoundingClientRect().top
    - stage.clientHeight * S.readPos / 100;
  stage.scrollTo({ top, behavior: instant ? 'auto' : 'smooth' });
}
function gotoLine(li) {
  if (!lines.length) return;
  li = Math.max(0, Math.min(lines.length - 1, li));
  committed = lines[li].wordStart - 1;
  lastFinal = '';
  setPos(committed);
}

function updateInfo() {
  const n = words.length;
  $('#info').textContent = n ? `${n} woorden · ≈ ${fmtTime(n / S.wpm * 60)}` : '';
}

/* ================= script laden & opslaan ================= */
// Het geopende bestand onthouden, zodat "Opslaan" ook na herstarten van de app nog terugschrijft
function idb(mode, fn) {
  return new Promise((res, rej) => {
    const r = indexedDB.open('prompter', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onerror = () => rej(r.error);
    r.onsuccess = () => {
      const tx = r.result.transaction('kv', mode), q = fn(tx.objectStore('kv'));
      tx.oncomplete = () => res(q?.result);
      tx.onerror = () => rej(tx.error);
    };
  });
}
function setHandle(h) {
  fileHandle = h || null;
  idb('readwrite', st => fileHandle ? st.put(fileHandle, 'file') : st.delete('file')).catch(() => {});
  $('#btnReload').hidden = !fileHandle;
}
async function ensurePermission(mode) {
  if (!fileHandle) return false;
  const o = { mode };
  try {
    if ((await fileHandle.queryPermission?.(o)) === 'granted') return true;
    return (await fileHandle.requestPermission?.(o)) === 'granted';
  } catch { return false; }
}
let dirty = false;   // aanpassingen in de app die nog niet in het bestand staan
let warnedMod = 0;
function setDirty(v) { dirty = v; $('#btnEdit').classList.toggle('dirty', v); }

async function saveToFile(text) {
  if (!(await ensurePermission('readwrite'))) { toast('Geen toestemming om het bestand te overschrijven.'); return false; }
  const cur = await fileHandle.getFile();
  if (fileMod && cur.lastModified !== fileMod &&
      !confirm(`"${cur.name}" is buiten de app aangepast sinds je het opende.\nToch overschrijven met de versie uit de app?`)) return false;
  const w = await fileHandle.createWritable();
  await w.write(text); await w.close();
  fileMod = (await fileHandle.getFile()).lastModified;
  setDirty(false);
  return true;
}

function loadText(text, name, mod, keepPosition) {
  const keep = keepPosition ? curLine : 0;
  scriptText = text; scriptName = name || 'script.md'; fileMod = mod || 0;
  blocks = parseMarkdown(text);
  render(keep);
  document.title = 'Prompter — ' + scriptName;
  try { localStorage.setItem(KEY_SCRIPT, JSON.stringify({ name: scriptName, text })); } catch {}
  $('#btnReload').hidden = !fileHandle;
  $('#welcome').hidden = true;
  setDirty(false);
}
async function openFile() {
  if (window.showOpenFilePicker) {
    try {
      const [h] = await showOpenFilePicker({
        types: [{ description: 'Markdown', accept: { 'text/markdown': ['.md', '.markdown', '.txt'] } }],
      });
      setHandle(h);
      const f = await h.getFile();
      loadText(await f.text(), f.name, f.lastModified);
    } catch (e) { if (e.name !== 'AbortError') toast(e.message); }
  } else $('#file').click();
}
async function reloadFile(silent) {
  if (!fileHandle || state === 'running') return;
  if (!silent && !(await ensurePermission('read'))) return;
  try {
    const f = await fileHandle.getFile();
    if (silent && f.lastModified === fileMod) return;
    if (dirty) {   // niet zomaar je aanpassingen uit de app weggooien
      if (silent) {   // één keer waarschuwen; fileMod blijft staan zodat Opslaan straks om bevestiging vraagt
        if (warnedMod !== f.lastModified) toast('Let op: het bestand is buiten de app gewijzigd, en jij hebt nog niet-opgeslagen aanpassingen.', 5000);
        warnedMod = f.lastModified; return;
      }
      if (!confirm('Je aanpassingen in de app zijn nog niet opgeslagen. Toch opnieuw inlezen?')) return;
    }
    loadText(await f.text(), f.name, f.lastModified, true);
    toast('Script opnieuw ingelezen');
  } catch (e) { if (!silent) toast('Kon bestand niet lezen: ' + e.message); }
}
async function loadFileObject(f) {
  setHandle(null);
  loadText(await f.text(), f.name, f.lastModified);
}

/* ================= opname ================= */
let recorder = null, recStream = null, recChunks = [], recMime = '';
let recT0 = 0, recPausedAcc = 0, recPausedAt = 0, recLog = [];
let takes = [], timerInt = 0, meterRAF = 0, audioCtx = null;

async function getMicStream() {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: S.micId ? { exact: S.micId } : undefined,
      echoCancellation: false, autoGainControl: false,
      noiseSuppression: S.noiseSuppression, channelCount: 1,
    },
  });
}
function startRecorder(stream) {
  recStream = stream;
  recMime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
    .find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
  recorder = new MediaRecorder(stream, recMime ? { mimeType: recMime, audioBitsPerSecond: 192000 } : {});
  recMime = recorder.mimeType || recMime || 'audio/webm';
  recChunks = [];
  recorder.ondataavailable = e => { if (e.data.size) recChunks.push(e.data); };
  recorder.start(1000);
  recT0 = performance.now(); recPausedAcc = 0; recPausedAt = 0; recLog = [];
  logDiag('opname gestart', recMime);
  document.body.classList.add('recording');
  timerInt = setInterval(() => { $('#timer').textContent = fmtTime(recTime()); }, 250);
  startMeter(stream);
}
function recTime() {
  if (!recT0) return 0;
  const now = recPausedAt || performance.now();
  return (now - recT0 - recPausedAcc) / 1000;
}
function logLine(li) {
  if (!recorder || state !== 'running' || !lines[li]) return;
  const l = lines[li];
  if (recLog.length && recLog[recLog.length - 1].text === l.text) return; // zelfde regel (bv. na pauze)
  recLog.push({ t: recTime(), li, text: l.text, section: l.section >= 0 ? sections[l.section].title : null, tFirst: null, tLast: null });
}
/* onthoud wanneer woorden van de huidige regel herkend werden (voor strakke ondertitels) */
function noteSaid(lo, hi) {
  if (!recorder || state !== 'running') return;
  const seg = recLog[recLog.length - 1];
  if (!seg) return;
  const t = recTime();
  for (let i = lo; i <= hi; i++) {
    if (words[i].line !== seg.li) continue;
    if (seg.tFirst == null) seg.tFirst = t;
    seg.tLast = t;
  }
}
function finishRecording() {
  return new Promise(resolve => {
    if (!recorder) return resolve(null);
    const r = recorder, duration = recTime(), log = recLog, diagLog = diag.slice();
    r.onstop = () => {
      const blob = new Blob(recChunks, { type: recMime });
      recStream.getTracks().forEach(t => t.stop());
      stopMeter();
      clearInterval(timerInt);
      document.body.classList.remove('recording');
      const n = takes.length + 1;
      const base = scriptName.replace(/\.(md|markdown|txt)$/i, '').replace(/[^\w\-]+/g, '_') || 'opname';
      const take = {
        name: `${base}_take${n}_${stamp()}`, blob, mime: recMime, duration, log, diag: diagLog,
        url: URL.createObjectURL(blob), saved: false,
      };
      takes.push(take);
      recorder = null; recStream = null; recT0 = 0;
      resolve(take);
    };
    r.stop();
  });
}
function startMeter(stream) {
  try {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const an = audioCtx.createAnalyser(); an.fftSize = 1024;
    audioCtx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize), cv = $('#meter'), cx = cv.getContext('2d');
    let peak = 0;
    const draw = () => {
      an.getFloatTimeDomainData(buf);
      let m = 0; for (const v of buf) m = Math.max(m, Math.abs(v));
      peak = Math.max(m, peak * 0.92);
      cx.clearRect(0, 0, cv.width, cv.height);
      cx.fillStyle = peak > 0.95 ? '#e33' : peak > 0.6 ? '#eb3' : '#3c6';
      cx.fillRect(0, 0, cv.width * Math.min(1, Math.sqrt(peak)), cv.height);
      meterRAF = requestAnimationFrame(draw);
    };
    draw();
  } catch {}
}
function stopMeter() {
  cancelAnimationFrame(meterRAF);
  if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; }
}

async function toWav(blob) {
  const ac = new (window.AudioContext || window.webkitAudioContext)();
  const buf = await ac.decodeAudioData(await blob.arrayBuffer());
  ac.close().catch(() => {});
  const ch = buf.numberOfChannels, sr = buf.sampleRate, len = buf.length, bytes = len * ch * 2;
  const dv = new DataView(new ArrayBuffer(44 + bytes));
  const str = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); dv.setUint32(4, 36 + bytes, true); str(8, 'WAVE'); str(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, ch, true);
  dv.setUint32(24, sr, true); dv.setUint32(28, sr * ch * 2, true); dv.setUint16(32, ch * 2, true);
  dv.setUint16(34, 16, true); str(36, 'data'); dv.setUint32(40, bytes, true);
  const data = Array.from({ length: ch }, (_, i) => buf.getChannelData(i));
  let o = 44;
  for (let i = 0; i < len; i++) for (let c = 0; c < ch; c++) {
    const s = Math.max(-1, Math.min(1, data[c][i]));
    dv.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2;
  }
  return new Blob([dv], { type: 'audio/wav' });
}

/* ================= ondertitels & hoofdstukken =================
   De spraakherkenning loopt ~1 s achter op je stem. Daarom zoeken we na de take
   in de opname zelf waar je echt praat, en leggen de regels daarop. */

// spraakdetectie: per 10 ms bepalen of er stem klinkt
async function speechFrames(take) {
  if (take.vad) return take.vad;
  const ac = new (window.AudioContext || window.webkitAudioContext)();
  const buf = await ac.decodeAudioData(await take.blob.arrayBuffer());
  ac.close().catch(() => {});
  const d = buf.getChannelData(0), hop = Math.round(buf.sampleRate * 0.01), n = Math.floor(d.length / hop);
  const db = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let e = 0;
    for (let i = f * hop, end = i + hop; i < end; i++) e += d[i] * d[i];
    db[f] = 10 * Math.log10(e / hop + 1e-12);
  }
  const sorted = Float32Array.from(db).sort();
  const noise = sorted[Math.floor(n * 0.1)], loud = sorted[Math.floor(n * 0.97)];
  const thr = noise + Math.max(6, (loud - noise) * 0.65); // hoog genoeg om ademhaling te negeren
  const v = new Uint8Array(n);
  for (let f = 0; f < n; f++) v[f] = f > 25 && db[f] > thr ? 1 : 0;   // eerste 0,25 s: klik van de microfoon
  const runs = (val, maxLen, set) => {      // korte runs van `val` omzetten
    for (let f = 0; f < n;) {
      if (v[f] !== val) { f++; continue; }
      let g = f; while (g < n && v[g] === val) g++;
      if (g - f < maxLen && f > 0 && g < n) v.fill(set, f, g);
      f = g;
    }
  };
  runs(0, 25, 1);   // pauzes < 250 ms horen bij hetzelfde stuk
  runs(1, 6, 0);    // tikjes < 60 ms zijn geen spraak
  take.vad = { v, n };
  return take.vad;
}
const fr = t => Math.round(t * 100);
function firstVoiced(vad, from, to) {
  for (let f = Math.max(0, fr(from)); f < Math.min(vad.n, fr(to)); f++) if (vad.v[f]) return f / 100;
  return null;
}
function lastVoiced(vad, to, from) {
  for (let f = Math.min(vad.n - 1, fr(to)); f >= Math.max(0, fr(from)); f--) if (vad.v[f]) return (f + 1) / 100;
  return null;
}
function runEnd(vad, t) {
  let f = fr(t); while (f < vad.n && vad.v[f]) f++;
  return f / 100;
}

// Stopt de ondertitel bij een stilte van ≥ 1 s, zodra er genoeg gesproken is voor het aantal woorden.
function naturalEnd(vad, start, limit, text) {
  const need = text.split(/\s+/).length / 3 * 0.5;   // ~3 woorden/s, minstens de helft gehoord
  let voiced = 0, silence = 0, lastV = null;
  for (let f = fr(start); f < Math.min(vad.n, fr(limit)); f++) {
    if (vad.v[f]) { voiced++; silence = 0; lastV = (f + 1) / 100; }
    else if (++silence >= 100 && voiced / 100 >= need && lastV != null) return lastV;
  }
  return null;
}

async function alignTake(take) {
  if (take.aligned) return take.aligned;
  // heen-en-weer (A → B → A binnen 4 s) is geen echte herhaling: B weghalen, A samenvoegen
  const ev = [];
  for (const e0 of take.log) {
    const e = { ...e0 }, last = ev[ev.length - 1], prev2 = ev[ev.length - 2];
    const merge = (a, b) => {
      a.tFirst = a.tFirst ?? b.tFirst;
      if (b.tLast != null) a.tLast = Math.max(a.tLast ?? 0, b.tLast);
    };
    if (e.restart) {   // zin opnieuw begonnen: de mislukte poging krijgt geen ondertitel
      while (ev.length && ev[ev.length - 1].li !== e.li && ev.length > 1 && ev[ev.length - 2].li === e.li) ev.pop();
      if (ev.length && ev[ev.length - 1].li === e.li) ev.pop();
      ev.push(e); continue;
    }
    if (last && last.li === e.li) { merge(last, e); continue; }
    if (prev2 && prev2.li === e.li && e.t - last.t < 4) { ev.pop(); merge(prev2, e); continue; }
    ev.push(e);
  }
  const segs = ev.map((e, i) => ({
    text: e.text, section: e.section, t0: e.t, tf: e.tFirst, tl: e.tLast,
    next: i + 1 < ev.length ? ev[i + 1].t : take.duration,
  }));
  let vad = null;
  try { vad = await speechFrames(take); } catch {}
  if (!vad || !vad.v.some(x => x)) {
    take.aligned = segs.map(s => ({ ...s, start: s.t0, end: s.next }));
    return take.aligned;
  }
  // vertraging van de herkenning schatten: tijd tussen einde spraak en herkenning van het laatste woord
  const diffs = [];
  for (const s of segs) {
    if (s.tl == null) continue;
    const e = lastVoiced(vad, s.tl, s.tl - 4);
    if (e != null) diffs.push(s.tl - e);
  }
  diffs.sort((a, b) => a - b);
  const L = Math.max(0.3, Math.min(2.5, diffs.length ? diffs[diffs.length >> 1] : 1.2));

  let prevEnd = 0;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i], nxt = segs[i + 1];
    if (s.tf == null && s.tl == null) {
      // van deze regel is geen woord herkend: alleen houden als er daarna echt gepraat wordt
      const st = firstVoiced(vad, prevEnd + 0.25, s.next);
      if (st == null) { s.skip = true; continue; }
      s.start = st;
      let en = lastVoiced(vad, s.next, st) ?? st + 0.6;
      en = naturalEnd(vad, st, en, s.text) ?? en;
      s.end = Math.min(en + 0.15, take.duration);
      prevEnd = s.end;
      continue;
    }
    const anchor = (s.tl ?? s.next) - L;                       // geschat einde van deze zin
    const from = Math.max(prevEnd, Math.min(s.tf ?? s.t0, s.t0) - L - 2.5);
    let start = firstVoiced(vad, from, Math.max(anchor, from) + 0.5);
    let end = null;
    if (start != null) {
      end = vad.v[fr(anchor)] ? Math.min(runEnd(vad, anchor), anchor + 1.5) : lastVoiced(vad, anchor + 0.3, start);
      if (end == null || end < start + 0.3) end = Math.max(start + 0.6, anchor);
      // niet doorlopen in de volgende zin, waarvan het eerste woord al herkend was
      const cap = nxt?.tf != null ? nxt.tf - L - 0.4 : Infinity;
      if (end > cap && cap > start + 0.3) end = lastVoiced(vad, cap, start) ?? cap;
      // een pauze middenin (bv. na een verspreking) is niet het einde als er daarna nog woorden van deze zin herkend zijn
      const ne = naturalEnd(vad, start, end, s.text);
      if (ne != null && !(s.tl != null && ne < anchor - 1)) end = ne;
    } else { start = Math.max(prevEnd, s.t0 - L); end = Math.max(start + 0.6, s.next - L); }
    s.start = start;
    s.end = Math.min(end + 0.15, take.duration);   // klein staartje zodat het niet abrupt verdwijnt
    prevEnd = end;
  }
  const kept = segs.filter(s => !s.skip);
  for (let i = 0; i + 1 < kept.length; i++) if (kept[i].end > kept[i + 1].start) kept[i].end = kept[i + 1].start;
  take.aligned = kept;
  return kept;
}

async function buildSrt(take) {
  const segs = await alignTake(take), out = [];
  const ts = t => {
    const ms = Math.max(0, Math.round(t * 1000));
    const p = (n, w = 2) => String(n).padStart(w, '0');
    return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
  };
  for (const s of segs) {
    const { start, end } = s;
    if (end - start < 0.3) continue;
    // lange zinnen opknippen in stukjes van max ~12 woorden, tijd naar rato verdelen
    const w = s.text.split(' ');
    const parts = Math.ceil(w.length / 12), per = Math.ceil(w.length / parts);
    for (let j = 0; j < parts; j++) {
      const chunk = w.slice(j * per, (j + 1) * per);
      const a = start + (end - start) * (j * per) / w.length;
      const b = start + (end - start) * Math.min(w.length, (j + 1) * per) / w.length;
      out.push(`${out.length + 1}\n${ts(a)} --> ${ts(b)}\n${chunk.join(' ')}\n`);
    }
  }
  return out.join('\n');
}
async function buildChapters(take) {
  const segs = await alignTake(take), seen = new Set(), out = [];
  for (const s of segs) {
    if (!s.section || seen.has(s.section)) continue;
    seen.add(s.section);
    out.push({ t: out.length ? Math.max(0, s.start - 0.5) : 0, title: s.section });
  }
  return out.map(c => `${fmtTime(c.t)} ${c.title}`).join('\n');
}

/* ================= sessie: start / pauze / stop ================= */
async function startOrToggle() {
  if (!words.length) { toast('Open eerst een script.'); return; }
  if (state === 'idle') await begin();
  else if (state === 'running') pause();
  else if (state === 'paused') resume();
}
async function begin() {
  if (pos >= words.length - 1) gotoLine(0);
  diag = [];
  state = 'countdown';
  let stream = null;
  if (S.record) {
    if (!window.MediaRecorder || !navigator.mediaDevices) { toast('Opnemen wordt niet ondersteund in deze browser.'); }
    else {
      try { stream = await getMicStream(); }
      catch (e) { toast('Microfoon niet beschikbaar: ' + e.message, 5000); state = 'idle'; return; }
    }
  }
  if (S.mode === 'speech' && useLocal()) loadVosk().catch(() => {});   // laden tijdens het aftellen
  const ok = await countdown(S.countdown);
  if (!ok) { stream && stream.getTracks().forEach(t => t.stop()); state = 'idle'; updateButtons(); return; }
  state = 'running';
  if (stream) startRecorder(stream);
  document.body.classList.add('running');
  logLine(curLine);
  startFollower();
  acquireWakeLock();
  updateButtons();
}
function pause() {
  state = 'paused';
  stopFollower();
  if (recorder && recorder.state === 'recording') { recorder.pause(); recPausedAt = performance.now(); }
  document.body.classList.add('paused');
  document.body.classList.remove('running');
  updateButtons();
}
function resume() {
  if (recorder && recorder.state === 'paused') {
    recPausedAcc += performance.now() - recPausedAt; recPausedAt = 0; recorder.resume();
  }
  state = 'running';
  document.body.classList.remove('paused');
  document.body.classList.add('running');
  logLine(curLine);
  startFollower();
  updateButtons();
}
async function stop() {
  if (state === 'countdown') { state = 'idle'; return; }
  if (state === 'idle') return;
  stopFollower();
  releaseWakeLock();
  state = 'idle';
  document.body.classList.remove('running', 'paused', 'show-ui');
  updateButtons();
  const take = await finishRecording();
  if (take) { renderTakes(); $('#dlgTakes').showModal(); }
}
function countdown(n) {
  return new Promise(resolve => {
    if (!n) return resolve(true);
    const el = $('#countdown');
    el.hidden = false; el.textContent = n;
    const int = setInterval(() => {
      if (state !== 'countdown') { clearInterval(int); el.hidden = true; return resolve(false); }
      n--;
      if (n <= 0) { clearInterval(int); el.hidden = true; resolve(true); }
      else el.textContent = n;
    }, 1000);
  });
}
function updateButtons() {
  const b = $('#btnPlay');
  b.textContent = state === 'running' ? '⏸ Pauze' : state === 'paused' ? '▶ Verder' : '▶ Start';
  $('#btnStop').disabled = state === 'idle';
}

let wakeLock = null;
async function acquireWakeLock() { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {} }
function releaseWakeLock() { try { wakeLock?.release(); } catch {} wakeLock = null; }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state === 'running') acquireWakeLock();
});

/* ================= takes-venster ================= */
function renderTakes() {
  $('#takeCount').textContent = takes.length;
  const list = $('#takeList');
  list.innerHTML = '';
  if (!takes.length) { list.innerHTML = '<p class="muted">Nog geen opnames.</p>'; return; }
  takes.slice().reverse().forEach(t => {
    const ext = t.mime.includes('mp4') ? 'm4a' : t.mime.includes('ogg') ? 'ogg' : 'webm';
    const div = document.createElement('div');
    div.className = 'take';
    div.innerHTML = `
      <div class="take-head"><b></b><span class="muted">${fmtTime(t.duration)}</span></div>
      <audio controls preload="metadata"></audio>
      <div class="row">
        <button type="button" data-a="wav" class="primary">⬇ WAV</button>
        <button type="button" data-a="orig">⬇ .${ext}</button>
        <button type="button" data-a="srt" title="Ondertitels voor YouTube">⬇ Ondertitels .srt</button>
        <button type="button" data-a="chap" title="Kopieer tijdstempels voor in je videobeschrijving">📋 Hoofdstukken</button>
        ${navigator.canShare ? '<button type="button" data-a="share">Delen…</button>' : ''}
        <button type="button" data-a="diag" title="Wat de spraakherkenning deed — handig bij problemen">🩺 Diagnose</button>
        <button type="button" data-a="del" class="danger">Verwijder</button>
      </div>`;
    $('b', div).textContent = t.name;
    $('audio', div).src = t.url;
    div.addEventListener('click', async e => {
      const a = e.target.dataset?.a; if (!a) return;
      if (a === 'wav') {
        e.target.disabled = true; e.target.textContent = 'Bezig…';
        try { download(await toWav(t.blob), t.name + '.wav'); t.saved = true; }
        catch (err) { toast('WAV maken mislukt: ' + err.message); }
        e.target.disabled = false; e.target.textContent = '⬇ WAV';
      } else if (a === 'orig') { download(t.blob, `${t.name}.${ext}`); t.saved = true; }
      else if (a === 'srt') {
        if (!t.log.length) return toast('Geen regel-tijden opgenomen.');
        download(new Blob([await buildSrt(t)], { type: 'text/plain' }), t.name + '.srt');
      } else if (a === 'chap') {
        const txt = await buildChapters(t);
        if (!txt) return toast('Geen # koppen in je script, dus geen hoofdstukken.');
        try { await navigator.clipboard.writeText(txt); toast('Hoofdstukken gekopieerd:\n' + txt, 4000); }
        catch { download(new Blob([txt], { type: 'text/plain' }), t.name + '_hoofdstukken.txt'); }
      } else if (a === 'share') {
        const f = new File([t.blob], `${t.name}.${ext}`, { type: t.mime });
        try { await navigator.share({ files: [f], title: t.name }); t.saved = true; } catch {}
      } else if (a === 'diag') {
        const txt = (t.diag || []).map(d => `${d.t.toFixed(2).padStart(8)}s  ${d.type.padEnd(18)} ${d.detail}`).join('\n');
        download(new Blob([txt || '(leeg)'], { type: 'text/plain' }), t.name + '_diagnose.txt');
      } else if (a === 'del') {
        if (!t.saved && !confirm('Deze opname is nog niet gedownload. Toch verwijderen?')) return;
        URL.revokeObjectURL(t.url);
        takes = takes.filter(x => x !== t);
        renderTakes();
      }
    });
    list.append(div);
  });
}
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

/* ================= hulpjes ================= */
function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
}
function stamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}
let toastTimer = 0;
function toast(msg, ms = 2500) {
  const t = $('#toast');
  t.textContent = msg; t.style.whiteSpace = 'pre-line'; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
let uiTimer = 0;
function flashUI() {
  document.body.classList.add('show-ui');
  clearTimeout(uiTimer);
  uiTimer = setTimeout(() => document.body.classList.remove('show-ui'), 3000);
}
function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}
function setFont(d) { S.fontSize = Math.max(20, Math.min(140, S.fontSize + d)); saveSettings(); scrollToLine(curLine, true); }

/* ================= instellingen-venster ================= */
async function openSettings() {
  const f = $('#dlgSettings form');
  // microfoons opsommen
  try {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput');
    const sel = f.elements.micId;
    sel.innerHTML = '<option value="">Standaard</option>' + devs
      .filter(d => d.deviceId && d.deviceId !== 'default')
      .map((d, i) => `<option value="${d.deviceId}">${(d.label || 'Microfoon ' + (i + 1)).replace(/</g, '&lt;')}</option>`).join('');
  } catch {}
  for (const el of f.elements) {
    if (!el.name || !(el.name in S)) continue;
    if (el.type === 'checkbox') el.checked = !!S[el.name]; else el.value = S[el.name];
  }
  showOutputs();
  $('#versie').textContent = 'versie ' + VERSIE;
  $('#dlgSettings').showModal();
}
function showOutputs() {
  const units = { fontSize: ' px', width: ' %', readPos: ' %', wpm: '', countdown: ' s' };
  $$('#dlgSettings output').forEach(o => { o.textContent = S[o.dataset.for] + (units[o.dataset.for] || ''); });
}
$('#dlgSettings form').addEventListener('input', e => {
  const el = e.target; if (!el.name) return;
  const v = el.type === 'checkbox' ? el.checked : el.type === 'range' ? +el.value : el.value;
  const old = S[el.name];
  S[el.name] = v;
  saveSettings(); showOutputs();
  if (el.name === 'split' && scriptText) { blocks = parseMarkdown(scriptText); render(curLine); }
  if (['fontSize', 'width', 'readPos'].includes(el.name)) scrollToLine(curLine, true);
  if (state === 'running' && ['lang', 'wpm', 'engine'].includes(el.name) && old !== v) { stopFollower(); startFollower(); }
});

/* ================= events ================= */
$('#btnOpen').onclick = openFile;
$('#wOpen').onclick = openFile;
$('#btnReload').onclick = () => reloadFile(false);
$('#file').onchange = e => { const f = e.target.files[0]; if (f) loadFileObject(f); e.target.value = ''; };
$('#wSample').onclick = () => { setHandle(null); loadText(SAMPLE, 'voorbeeld.md'); };
$('#btnPlay').onclick = startOrToggle;
$('#btnStop').onclick = stop;
$('#btnPrev').onclick = () => gotoLine(curLine - 1);
$('#btnNext').onclick = () => gotoLine(curLine + 1);
$('#selMode').onchange = e => {
  S.mode = e.target.value; saveSettings();
  if (state === 'running') { stopFollower(); startFollower(); }
  e.target.blur();
};
$('#btnRec').onclick = () => {
  if (state !== 'idle') return toast('Opname aan/uit kan alleen als de prompter stilstaat.');
  S.record = !S.record; saveSettings(); toast(S.record ? 'Audio wordt opgenomen bij start' : 'Geen audio-opname');
};
$('#btnSmaller').onclick = () => setFont(-4);
$('#btnBigger').onclick = () => setFont(4);
$('#btnMirror').onclick = () => { S.mirror = !S.mirror; saveSettings(); };
$('#btnFull').onclick = toggleFullscreen;
$('#btnSettings').onclick = openSettings;
$('#btnTakes').onclick = () => { renderTakes(); $('#dlgTakes').showModal(); };

// bewerken
function openEditor(li) {
  const ta = $('#editText');
  ta.value = scriptText || '';
  const canWrite = !!fileHandle?.createWritable;
  $('#editSave').hidden = !canWrite;
  $('#editApply').classList.toggle('primary', !canWrite);
  $('#editShare').hidden = !navigator.canShare?.({ files: [new File([''], 'x.md', { type: 'text/markdown' })] });
  $('#editTarget').textContent = canWrite
    ? `💾 "Opslaan" schrijft terug naar: ${fileHandle.name}`
    : scriptText && scriptName !== 'voorbeeld.md'
      ? '⚠ Deze browser kan het originele bestand niet overschrijven (bv. op Android). "Toepassen" werkt alleen in de app; bewaar je versie met Download of Delen (→ Dropbox).'
      : '';
  $('#dlgEdit').showModal();
  // een zin bewerken: die regels in het script selecteren
  const l = lines[li];
  if (l?.src?.length) {
    const all = ta.value.split('\n');
    const a = l.src[0], b = l.src[l.src.length - 1];
    let from = 0; for (let i = 0; i < a; i++) from += all[i].length + 1;
    let to = from; for (let i = a; i <= b; i++) to += all[i].length + 1;
    ta.focus();
    ta.setSelectionRange(from, Math.max(from, to - 1));
    ta.scrollTop = Math.max(0, ta.scrollHeight * a / all.length - ta.clientHeight / 3);
  }
}
function applyEdit() {
  const text = $('#editText').value;
  if (text === scriptText) return false;
  const h = fileHandle, mod = fileMod;
  loadText(text, scriptName || 'script.md', mod, true);
  fileHandle = h; fileMod = mod;
  $('#btnReload').hidden = !fileHandle;
  setDirty(true);
  return true;
}
$('#btnEdit').onclick = () => openEditor();
$('#wPaste').onclick = () => openEditor();
$('#editApply').onclick = () => {
  applyEdit();
  $('#dlgEdit').close();
  if (dirty) toast(fileHandle ? 'Toegepast, nog niet opgeslagen in het bestand' : 'Toegepast in de app');
};
$('#editSave').onclick = async () => {
  applyEdit();
  try {
    if (await saveToFile(scriptText)) { $('#dlgEdit').close(); toast('Opgeslagen in ' + fileHandle.name); }
  } catch (e) { toast('Opslaan mislukt: ' + e.message, 5000); }
};
$('#editDownload').onclick = () => {
  applyEdit();
  download(new Blob([scriptText], { type: 'text/markdown' }), scriptName || 'script.md');
  setDirty(false);
};
$('#editShare').onclick = async () => {
  applyEdit();
  try {
    await navigator.share({ files: [new File([scriptText], scriptName || 'script.md', { type: 'text/markdown' })], title: scriptName });
    setDirty(false);
  } catch {}
};
$('#editText').addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); ($('#editSave').hidden ? $('#editApply') : $('#editSave')).click(); }
});
// dubbelklik of lang ingedrukt houden op een zin = die zin bewerken
const editLineAt = e => {
  if (state === 'running') return;
  const l = e.target.closest('.line[data-line]');
  if (!l) return;
  e.preventDefault();
  openEditor(+l.dataset.line);
};
$('#stage').addEventListener('dblclick', editLineAt);
$('#stage').addEventListener('contextmenu', editLineAt);

// klikken in de tekst: tijdens lopen = UI tonen, anders = naar dat woord springen
$('#stage').addEventListener('click', e => {
  if (state === 'running') { flashUI(); return; }
  const w = e.target.closest('.w');
  if (w) { committed = +w.dataset.i - 1; lastFinal = ''; setPos(committed); return; }
  const l = e.target.closest('.line[data-line]');
  if (l) gotoLine(+l.dataset.line);
});
document.addEventListener('mousemove', () => { if (state === 'running') flashUI(); });

document.addEventListener('keydown', e => {
  if (e.target.closest('input, textarea, select') || $('dialog[open]')) return;
  const k = e.key;
  if (k === ' ' || k === 'b' || k === '.') { e.preventDefault(); startOrToggle(); }
  else if (['ArrowDown', 'ArrowRight', 'PageDown'].includes(k)) { e.preventDefault(); gotoLine(curLine + 1); }
  else if (['ArrowUp', 'ArrowLeft', 'PageUp'].includes(k)) { e.preventDefault(); gotoLine(curLine - 1); }
  else if (k === 'Escape') stop();
  else if (k === 'Home') { e.preventDefault(); gotoLine(0); }
  else if (k === 'End') { e.preventDefault(); gotoLine(lines.length - 1); }
  else if (k === 'm' || k === 'M') { S.mirror = !S.mirror; saveSettings(); }
  else if (k === '+' || k === '=') setFont(4);
  else if (k === '-' || k === '_') setFont(-4);
  else if (k === '[' || k === ']') {
    S.wpm = Math.max(60, Math.min(240, S.wpm + (k === ']' ? 10 : -10))); saveSettings();
    if (state === 'running' && S.mode === 'auto') startAuto();
    toast(`Tempo: ${S.wpm} woorden/min`);
  } else if (k === 'f' || k === 'F') toggleFullscreen();
  else if ((k === 'e' || k === 'E') && state !== 'running') { e.preventDefault(); openEditor(curLine); }
  else if ((e.ctrlKey || e.metaKey) && k === 's') { e.preventDefault(); if (dirty && fileHandle) saveToFile(scriptText).then(ok => ok && toast('Opgeslagen in ' + fileHandle.name)); }
});

// slepen & neerzetten
let dragDepth = 0;
addEventListener('dragenter', e => { e.preventDefault(); dragDepth++; $('#drop').hidden = false; });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#drop').hidden = true; } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', async e => {
  e.preventDefault(); dragDepth = 0; $('#drop').hidden = true;
  const item = [...(e.dataTransfer.items || [])].find(i => i.kind === 'file');
  if (item?.getAsFileSystemHandle) {
    try { const h = await item.getAsFileSystemHandle(); if (h?.kind === 'file') { setHandle(h); const f = await h.getFile(); return loadText(await f.text(), f.name, f.lastModified); } } catch {}
  }
  const f = e.dataTransfer.files[0];
  if (f) loadFileObject(f);
});

// bestand aangepast in je editor? Bij terugkeren naar dit venster automatisch herladen
addEventListener('focus', () => reloadFile(true));
addEventListener('resize', () => scrollToLine(curLine, true));
addEventListener('beforeunload', e => {
  if (takes.some(t => !t.saved) || recorder || dirty) { e.preventDefault(); e.returnValue = ''; }
});

/* ================= voorbeeldscript ================= */
const SAMPLE = `# Intro

> Kijk recht in de lens. Glimlach!

Hoi allemaal en welkom terug op het kanaal.
Vandaag laat ik je zien hoe je met **gratis software** een teleprompter gebruikt die je stem volgt.

# Hoe het werkt

Je schrijft je script gewoon in een markdown-bestand.
Elke zin wordt een regel op het scherm.
Zodra je een zin hebt uitgesproken, springt de markering naar de volgende.

> Pauze. Laat de demo zien.

---

Verspreek je je? Geen probleem, begin de zin gewoon opnieuw.
De prompter zoekt zelf weer op waar je bent.

# Afsluiting

Vond je dit handig? Abonneer je dan en laat een reactie achter.
Tot de volgende keer!
`;

/* ================= start ================= */
applySettings();
updateButtons();
(() => {
  const sup = [];
  if (!SR) sup.push('⚠ Spraakherkenning ontbreekt in deze browser (gebruik Chrome, Edge of Safari).');
  if (!window.MediaRecorder) sup.push('⚠ Audio-opname wordt hier niet ondersteund.');
  if (!window.isSecureContext) sup.push('⚠ Deze pagina is niet beveiligd (geen https), dus de microfoon werkt niet. Open Prompter via https://vtuls39.github.io/prompter/');
  $('#support').textContent = sup.join(' ') || 'Tip: Chrome of Edge geeft de beste stemherkenning.';
  try {
    const saved = JSON.parse(localStorage.getItem(KEY_SCRIPT) || 'null');
    if (saved?.text) {
      loadText(saved.text, saved.name);
      idb('readonly', st => st.get('file')).then(h => {
        if (h && h.name === saved.name) { fileHandle = h; $('#btnReload').hidden = false; }
      }).catch(() => {});
    }
    else $('#welcome').hidden = false;
  } catch { $('#welcome').hidden = false; }
})();
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// voor testen in de console
window.prompter = { follow, tokens, parseMarkdown, setPos, gotoLine, get pos() { return pos; }, get curLine() { return curLine; }, get words() { return words; }, get lines() { return lines; }, buildSrt, buildChapters, alignTake };

'use strict';
/* Test-harnas voor Prompter.
   Elke test krijgt een verse app in een iframe. De testfunctie wordt als tekst ín dat venster
   uitgevoerd (indirecte eval), zodat hij bij alle interne functies en variabelen van app.js kan
   (S, words, lines, follow, onSpeech, alignTake, ...). Een testfunctie mag dus geen variabelen van
   buiten gebruiken: geef alles mee als argument.

   Uitkomst staat ook in window.__results  → { done, passed, failed, tests: [...] }  */

const VOORBEELD_FIXTURE = `*Hook*
ik heb lang gedacht dat dit een goed idee was
gewoon om te proberen.

maar…

ik denk dat ik me vergist heb.
Of toch niet --
we zullen zien.

(pauze)

<!-- deze notitie
loopt over twee regels -->
**1. Het eerste punt**
Op de fiets ben je gewoon hier.
en ergens halverwege…\\
snapte ik het eindelijk.

> Kijk in de lens.

---
Dat bleek uiteindelijk genoeg
om weer verder te komen.

ik dacht altijd dat het een smoes was om te wandelen.

Nu weet ik…
soms is wandelen precies wat nodig is.

(fade out)
`;

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

/* ---------------- hulpmiddelen ---------------- */
async function freshApp() {
  const box = document.getElementById('frames');
  box.innerHTML = '';
  const f = document.createElement('iframe');
  f.src = '../index.html';
  box.append(f);
  await new Promise(r => f.onload = r);
  const w = f.contentWindow;
  // even wachten tot app.js klaar is
  for (let i = 0; i < 50 && !w.prompter; i++) await new Promise(r => setTimeout(r, 50));
  if (!w.prompter) throw new Error('app.js is niet geladen — syntaxfout? Kijk in de console van de testpagina.');
  w.eval(`
    window.__W = ms => new Promise(r => setTimeout(r, ms));
    window.__R = (t, fin) => { const r = [{ transcript: t }]; r.isFinal = fin; return r; };
    window.confirm = () => true;
    S.countdown = 0; S.split = 'sentence'; S.mode = 'speech'; S.record = true;
  `);
  const inApp = (fn, ...args) => w.eval(`(${fn.toString()})(...${JSON.stringify(args)})`);
  return { w, inApp };
}
function eq(actual, expected, what) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${what}\n  verwacht: ${e}\n  gekregen: ${a}`);
}
function ok(cond, what) { if (!cond) throw new Error(what); }
function near(actual, expected, tol, what) {
  if (Math.abs(actual - expected) > tol) throw new Error(`${what}: ${actual} (verwacht ${expected} ± ${tol})`);
}

/* ---------------- script inlezen ---------------- */
test('Voorbeeldscript: regels, woorden, hoofdstukken', async ({ inApp }) => {
  const r = await inApp(() => {
    loadText(SAMPLE, 'voorbeeld.md');
    return { lines: lines.length, words: words.length, koppen: sections.map(s => s.title) };
  });
  eq(r, { lines: 11, words: 88, koppen: ['Intro', 'Hoe het werkt', 'Afsluiting'] }, 'voorbeeld');
});

test('Opmaak: *kop*, **1. kop**, (pauze), \\ aan regeleinde, commentaar', async ({ inApp }) => {
  const r = await inApp(md => {
    S.split = 'line'; loadText(md, 'fixture.md');
    return {
      koppen: sections.map(s => s.title),
      notes: [...document.querySelectorAll('.note')].map(e => e.textContent),
      vreemd: lines.map(l => l.text).filter(t => /[\\*]/.test(t)),
      eerste: lines[0].text, aantal: lines.length,
    };
  }, VOORBEELD_FIXTURE);
  eq(r.koppen, ['Hook', '1. Het eerste punt'], 'koppen');
  eq(r.notes, ['pauze', 'Kijk in de lens.', 'fade out'], 'regie-aanwijzingen');
  eq(r.vreemd, [], 'geen \\ of * zichtbaar');
  eq(r.eerste, 'ik heb lang gedacht dat dit een goed idee was', 'eerste regel');
  eq(r.aantal, 14, 'aantal regels (per regel)');
});

test('Zinnen splitsen: 3.5 en 12.000 blijven heel', async ({ inApp }) => {
  const r = await inApp(() => splitSentences('Het kost 3.5 euro. Of 12.000 euro! Echt? Ja.'));
  eq(r, ['Het kost 3.5 euro.', 'Of 12.000 euro!', 'Echt?', 'Ja.'], 'splitsing');
});

/* ---------------- stem volgen ---------------- */
test('Volgen: gewoon, met "eh", overgeslagen zin, herhaalde zin', async ({ inApp }) => {
  const r = await inApp(() => {
    loadText(SAMPLE, 'voorbeeld.md');
    const lineOf = p => lines.findIndex(l => p + 1 >= l.wordStart && p + 1 < l.wordEnd);
    let p = -1; const out = [];
    p = follow(p, tokens('hoi allemaal en welkom terug op het kanaal')); out.push(lineOf(p));
    p = follow(p, tokens('vandaag laat ik je zien hoe je met gratis software een teleprompter gebruikt die je stem volgt')); out.push(lineOf(p));
    p = follow(p, tokens('eh je schrijft je script gewoon in een mark down bestand')); out.push(lineOf(p));
    p = follow(p, tokens('zodra je een zin hebt uitgesproken springt de markering')); out.push(words[p].norm);
    p = follow(p, tokens('zodra je een zin hebt uitgesproken')); out.push(words[p].norm);
    return out;
  });
  eq(r, [1, 2, 3, 'markering', 'uitgesproken'], 'posities');
});

test('Volgen: getallen als woord of cijfer', async ({ inApp }) => {
  eq(await inApp(() => tokens('Eén twee, 3 één')), ['1', '2', '3', '1'], 'tokens');
});

test('Geen heen-en-weer door voorlopige herkenning; Android-dubbeling', async ({ inApp }) => {
  const r = await inApp(md => {
    S.split = 'line'; loadText(md, 'fixture.md');
    gotoLine(lines.findIndex(l => l.text === 'Dat bleek uiteindelijk genoeg'));
    const trace = [];
    const ev = (...rs) => { onSpeech({ resultIndex: 0, results: rs }); trace.push(lines[curLine].text.slice(0, 12)); };
    ev(__R('dat bleek uiteindelijk genoeg om weer verder', false));
    ev(__R('dat bleek uiteindelijk genoeg om weer verder te komen ik dacht', false));
    ev(__R('dat bleek uiteindelijk genoeg om weer', true));          // definitief valt terug
    ev(__R('dat bleek uiteindelijk genoeg om weer', true), __R('dat bleek uiteindelijk genoeg om weer verder te komen', true)); // Android
    return trace;
  }, VOORBEELD_FIXTURE);
  eq(r, ['om weer verd', 'ik dacht alt', 'ik dacht alt', 'ik dacht alt'], 'markering mag niet terugspringen');
});

test('Bewust herhaalde zin (5+ woorden) springt wel terug', async ({ inApp }) => {
  const r = await inApp(md => {
    S.split = 'line'; loadText(md, 'fixture.md');
    gotoLine(lines.findIndex(l => l.text.startsWith('Nu weet ik')));
    onSpeech({ resultIndex: 0, results: [__R('ik dacht altijd dat het een smoes was', true)] });
    return lines[curLine].text;
  }, VOORBEELD_FIXTURE);
  eq(r, 'ik dacht altijd dat het een smoes was om te wandelen.', 'terug naar herhaalde zin');
});

test('Android: herkenning stopt na elke zin, herstart mislukt eerst → luistert toch verder', async ({ inApp }) => {
  const r = await inApp(async () => {
    // Nep-spraakherkenning die zich gedraagt als Chrome op Android
    window.__fake = { lastEnd: 0, current: null, starts: 0 };
    SR = class {
      start() {
        if (performance.now() - __fake.lastEnd < 400) { const e = new Error('nog bezet'); e.name = 'InvalidStateError'; throw e; }
        __fake.current = this; __fake.starts++;
        setTimeout(() => this.onstart && this.onstart(), 10);
      }
      abort() {} stop() {}
      say(text) {   // één definitief resultaat, daarna stopt Android de sessie
        const res = [{ transcript: text }]; res.isFinal = true;
        this.onresult && this.onresult({ resultIndex: 0, results: [res] });
        setTimeout(() => { __fake.lastEnd = performance.now(); this.onend && this.onend(); }, 30);
      }
    };
    S.mode = 'speech'; S.record = false;
    loadText(SAMPLE, 'voorbeeld.md'); gotoLine(0);
    await begin();
    const waitLive = async () => { for (let i = 0; i < 60 && !recogLive; i++) await __W(50); return recogLive; };
    const out = { regels: [] };
    await waitLive();
    __fake.current.say('hoi allemaal en welkom terug op het kanaal'); out.regels.push(curLine);
    out.livetweede = await waitLive();
    __fake.current.say('vandaag laat ik je zien hoe je met gratis software een teleprompter gebruikt die je stem volgt'); out.regels.push(curLine);
    out.livederde = await waitLive();
    __fake.current.say('je schrijft je script gewoon in een markdown bestand'); out.regels.push(curLine);
    out.indicator = document.querySelector('#micState').className;
    out.mislukt = diag.filter(d => d.type === 'start mislukt').length;
    out.starts = __fake.starts;
    await stop();
    out.indicatorNaStop = document.querySelector('#micState').hidden;
    return out;
  });
  eq(r.regels, [1, 2, 3], 'markering loopt mee over drie zinnen');
  ok(r.livetweede && r.livederde, 'luistert weer na elke stop');
  ok(r.mislukt >= 1, 'mislukte herstart is opgevangen (' + r.mislukt + 'x)');
  eq(r.indicatorNaStop, true, 'indicator weg na stop');
});

test('Eigen herkenning (Vosk): luistert mee met de opname-microfoon, markering loopt mee', async ({ inApp }) => {
  const r = await inApp(async () => {
    // Nep-Vosk: hetzelfde gedrag als de echte bibliotheek, zonder model van 40 MB
    const recs = [];
    window.Vosk = { createModel: async url => ({ url, KaldiRecognizer: class {
      constructor(rate) { this.rate = rate; this.h = {}; this.fed = 0; this.removed = false; recs.push(this); }
      on(ev, f) { this.h[ev] = f; }
      acceptWaveform(b) { this.fed++; }
      remove() { this.removed = true; }
      emit(ev, result) { this.h[ev] && this.h[ev]({ result }); }
    } }) };
    voskModel = null;
    // nep-microfoon (een toon), zodat er audio door de keten loopt
    const ac = new AudioContext(), osc = ac.createOscillator(), dest = ac.createMediaStreamDestination();
    osc.connect(dest); osc.start();
    const origMic = getMicStream; getMicStream = async () => dest.stream;
    S.mode = 'speech'; S.record = true; S.engine = 'eigen'; S.countdown = 0;
    loadText(SAMPLE, 'voorbeeld.md'); gotoLine(0);
    await begin();
    for (let i = 0; i < 60 && !(recs.length && recs[0].fed); i++) await __W(50);
    const rec = recs[0], out = { regels: [] };
    out.gedeeldeStream = local && local.stream === recStream && !local.own;
    out.audioBinnen = rec.fed > 0;
    rec.emit('partialresult', { partial: 'hoi allemaal en welkom' });
    rec.emit('result', { text: 'hoi allemaal en welkom terug op het kanaal' }); out.regels.push(curLine);
    rec.emit('partialresult', { partial: 'vandaag laat ik zien hoe je met gratis software een tijdelijk' });
    rec.emit('result', { text: 'vandaag laat ik zien hoe je met gratis software een tijdelijk kranten gebruikt die je stem volgt' }); out.regels.push(curLine);
    out.indicator = document.querySelector('#micState').className;
    out.diag = diag.map(d => d.type);
    await stop();
    $('#dlgTakes').close();
    out.verwijderd = rec.removed;
    getMicStream = origMic; osc.stop(); ac.close();
    S.engine = 'auto';
    return out;
  });
  ok(r.gedeeldeStream, 'gebruikt dezelfde microfoonstream als de opname');
  ok(r.audioBinnen, 'audio komt bij de herkenner aan');
  eq(r.regels, [1, 2], 'markering loopt mee, ook met verkeerd verstane woorden');
  eq(r.indicator, 'live', 'indicator groen');
  ok(r.diag.includes('model klaar') && r.diag.includes('definitief'), 'diagnose logt model en resultaten');
  ok(r.verwijderd, 'herkenner opgeruimd na stop');
});

test('Pauze na bijna uitgesproken regel: verkeerd verstaan laatste woord houdt de markering niet vast', async ({ inApp }) => {
  const r = await inApp(async () => {
    loadText('Je schrijft je script gewoon in een markdown-bestand.\n\nElke zin wordt een regel op het scherm.\n\nDit is een vrij lange zin met heel veel woorden erin.', 't.md');
    gotoLine(0); state = 'running';
    const out = {};
    const say = (txt, fin) => { const res = [{ transcript: txt }]; res.isFinal = fin; lastFinal = ''; onSpeech({ resultIndex: 0, results: [res] }); heardSpeech(fin); };
    say('je schrijft je script gewoon in de markt anders', false);
    out.voorPauze = curLine;
    await __W(PAUZE_MS + 150);
    out.naPauze = curLine;
    gotoLine(2); state = 'running';
    say('dit is een vrij lange', true);      // nog 6 woorden over: niet afronden
    out.halverwege = curLine;
    state = 'idle';
    return out;
  });
  eq(r.voorPauze, 0, 'tijdens het praten blijft de regel staan');
  eq(r.naPauze, 1, 'na een korte pauze door naar de volgende regel');
  eq(r.halverwege, 2, 'halve zin + pauze: blijft staan');
});

test('Verspreking na afgeronde regel: zin opnieuw beginnen gaat terug; los "je" start geen nieuwe regel', async ({ inApp }) => {
  const r = await inApp(async () => {
    loadText('De boot vaart zelf weer op de rivier naar huis.\n\nWas dit een leuke tocht?\n\nTot de volgende keer!', 't.md');
    gotoLine(0); state = 'running';
    const say = (txt, fin) => { const res = [{ transcript: txt }]; res.isFinal = fin; lastFinal = ''; onSpeech({ resultIndex: 0, results: [res] }); heardSpeech(fin); };
    const out = {};
    say('de boot vaart zelf uit op de rivier', true);   // verspreking, "naar huis" niet gezegd
    await __W(50);
    out.afgerond = curLine;                             // gok: regel af
    say('de boten vaart zelf', false);                  // begint opnieuw
    out.opnieuw = curLine;
    say('de boten vaart zelf weer op de rivier naar huis', true);
    out.klaar = curLine;
    // los "je" mag de volgende regel niet starten
    gotoLine(0); setPos(lines[1].wordStart - 1); committed = pos; afgerond = null;
    say('ook dat je', true);
    out.losJe = { line: curLine, pos: pos - lines[1].wordStart };
    state = 'idle';
    return out;
  });
  eq(r.afgerond, 1, 'na pauze afgerond');
  eq(r.opnieuw, 0, 'opnieuw beginnen: terug naar de zin');
  eq(r.klaar, 1, 'zin afgemaakt: door naar de volgende');
  eq(r.losJe.pos, -1, 'los "je" telt niet als begin van de volgende regel');
});

test('Korte regel met verkeerd verstaan woord ("ze spreekt hier" voor "Verspreek je je?") blijft niet hangen', async ({ inApp }) => {
  const r = await inApp(async () => {
    loadText('Verspreek je je?\n\nGeen probleem, begin de zin gewoon opnieuw.', 't.md');
    gotoLine(0); state = 'running';
    const say = (txt, fin) => { const res = [{ transcript: txt }]; res.isFinal = fin; lastFinal = ''; onSpeech({ resultIndex: 0, results: [res] }); heardSpeech(fin); };
    say('ze spreekt hier', false);
    await __W(PAUZE_MS + 150);
    const out = { naPauze: curLine, deel: similar('spreek', 'verspreek'), geenDeel: similar('regel', 'regelmatig') && false };
    state = 'idle';
    return out;
  });
  ok(r.deel, '"spreek" telt als deel van "verspreek"');
  eq(r.naPauze, 1, 'na de pauze door naar "Geen probleem"');
});

test('Automatisch kiezen: telefoon + opname → eigen, anders Google', async ({ inApp }) => {
  const r = await inApp(() => {
    const keep = { ...S }, out = {};
    S.engine = 'auto'; S.lang = 'nl-NL';
    S.record = true; out.pcOpname = useLocal();
    S.engine = 'eigen'; out.eigen = useLocal();
    S.engine = 'google'; out.google = useLocal();
    Object.assign(S, keep);
    return out;
  });
  eq(r.pcOpname, false, 'op de computer met opname: Google');
  eq(r.eigen, true, 'eigen gekozen: eigen');
  eq(r.google, false, 'Google gekozen: Google');
});

/* ---------------- ondertitels uitlijnen ---------------- */
async function toneWav(inApp, parts, dur) {
  return inApp(async (parts, dur) => {
    const sr = 48000, oac = new OfflineAudioContext(1, sr * dur, sr);
    const osc = oac.createOscillator(), g = oac.createGain();
    osc.connect(g).connect(oac.destination); osc.frequency.value = 220;
    g.gain.setValueAtTime(0, 0);
    for (const [a, b] of parts) { g.gain.setValueAtTime(0.4, a); g.gain.setValueAtTime(0, b); }
    osc.start();
    const buf = await oac.startRendering();
    const d = buf.getChannelData(0), dv = new DataView(new ArrayBuffer(44 + d.length * 2));
    const str = (o, s) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
    str(0, 'RIFF'); dv.setUint32(4, 36 + d.length * 2, true); str(8, 'WAVEfmt '); dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, sr, true); dv.setUint32(28, sr * 2, true);
    dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); str(36, 'data'); dv.setUint32(40, d.length * 2, true);
    d.forEach((x, i) => dv.setInt16(44 + i * 2, x * 0x7fff, true));
    window.__blob = new Blob([dv], { type: 'audio/wav' });
  }, parts, dur);
}

test('Ondertitels vallen op de stem, pauze wordt niet meegenomen, heen-en-weer opgeruimd', async ({ inApp }) => {
  await toneWav(inApp, [[1.0, 2.5], [4.0, 4.8], [9.0, 11.0]], 13);
  const segs = await inApp(async () => {
    const log = [
      { t: 0.0, li: 0, text: 'Dit is de eerste zin van de test.', tFirst: 2.0, tLast: 3.6 },
      { t: 3.6, li: 1, text: 'kort.', tFirst: 5.0, tLast: 5.6 },
      { t: 9.6, li: 2, text: 'Een derde zin om mee te testen.', tFirst: 10.0, tLast: 10.2 },
      { t: 10.4, li: 1, text: 'kort.', tFirst: null, tLast: null },
      { t: 10.7, li: 2, text: 'Een derde zin om mee te testen.', tFirst: null, tLast: 12.1 },
    ];
    return (await alignTake({ blob: __blob, duration: 13, log })).map(s => [s.text.slice(0, 8), s.start, s.end]);
  });
  eq(segs.length, 3, 'aantal ondertitels (heen-en-weer weg)');
  const exp = [[1.0, 2.5], [4.0, 4.8], [9.0, 11.0]];
  segs.forEach((s, i) => { near(s[1], exp[i][0], 0.1, `start ${s[0]}`); near(s[2], exp[i][1] + 0.15, 0.15, `einde ${s[0]}`); });
});

test('Niet-uitgesproken laatste regel krijgt geen ondertitel', async ({ inApp }) => {
  await toneWav(inApp, [[0.5, 1.7], [2.8, 4.3]], 5.6);
  const segs = await inApp(async () => {
    const log = [
      { t: 0.1, li: 0, text: 'Hoi allemaal en welkom terug op het kanaal.', tFirst: 2.6, tLast: 2.6 },
      { t: 2.6, li: 1, text: 'Vandaag laat ik je zien hoe het werkt.', tFirst: 5.1, tLast: 5.1 },
      { t: 5.1, li: 2, text: 'Je schrijft je script.', tFirst: null, tLast: null },
    ];
    return (await alignTake({ blob: __blob, duration: 5.6, log })).map(s => s.text.slice(0, 6));
  });
  eq(segs, ['Hoi al', 'Vandaa'], 'alleen uitgesproken regels');
});

/* ---------------- opnemen ---------------- */
test('Opname: start, pauze telt niet mee, stop, WAV, SRT en hoofdstukken', async ({ inApp }) => {
  const r = await inApp(async () => {
    const ac = new AudioContext(); const osc = ac.createOscillator(); const dst = ac.createMediaStreamDestination();
    osc.connect(dst); osc.start();
    getMicStream = async () => dst.stream;
    S.mode = 'manual';
    loadText(SAMPLE, 'voorbeeld.md'); gotoLine(0);
    await begin();
    await __W(800);
    onSpeech({ resultIndex: 0, results: [__R('hoi allemaal en welkom terug op het kanaal', true)] });
    await __W(700);
    gotoLine(4);
    await __W(500);
    pause(); await __W(600); resume();
    await __W(400);
    await stop();
    document.querySelector('#dlgTakes').close();
    const t = takes[takes.length - 1];
    const wav = await toWav(t.blob);
    const head = new TextDecoder().decode(new Uint8Array(await wav.slice(0, 12).arrayBuffer()));
    ac.close();
    return { state, dur: t.duration, log: t.log.map(e => e.li), head, srt: await buildSrt(t), chap: await buildChapters(t), mime: t.mime };
  });
  eq(r.state, 'idle', 'toestand na stop');
  near(r.dur, 2.4, 0.3, 'duur zonder pauze');
  eq(r.log, [0, 1, 4], 'gelogde regels (geen dubbele na pauze)');
  ok(r.head.startsWith('RIFF') && r.head.endsWith('WAVE'), 'geldig WAV-bestand');
  ok(/^1\n\d\d:\d\d:\d\d,\d{3} --> /.test(r.srt), 'SRT-opmaak: ' + r.srt.slice(0, 40));
  ok(r.chap.startsWith('0:00 Intro'), 'hoofdstukken beginnen op 0:00: ' + r.chap);
});

/* ---------------- bewerken & opslaan ---------------- */
test('Zin bewerken: dubbelklik selecteert die zin in de editor', async ({ inApp }) => {
  const r = await inApp(md => {
    const out = {};
    for (const mode of ['line', 'sentence']) {
      S.split = mode; loadText(md, 'fixture.md');
      const el = [...document.querySelectorAll('.line[data-line]')].find(e => e.textContent.includes('snapte ik'));
      el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      const ta = document.querySelector('#editText');
      out[mode] = ta.value.slice(ta.selectionStart, ta.selectionEnd);
      document.querySelector('#dlgEdit').close();
    }
    return out;
  }, VOORBEELD_FIXTURE);
  eq(r.line, 'snapte ik het eindelijk.', 'per regel');
  eq(r.sentence, 'Op de fiets ben je gewoon hier.\nen ergens halverwege…\\\nsnapte ik het eindelijk.', 'per zin (hele alinea)');
});

test('Opslaan in bronbestand, niet-opgeslagen markering, conflict, herladen', async ({ inApp }) => {
  const r = await inApp(async () => {
    const root = await navigator.storage.getDirectory();
    const h = await root.getFileHandle('__prompter_test.md', { create: true });
    let w = await h.createWritable(); await w.write('Eerste zin.\n\nTweede zin.\n'); await w.close();
    setHandle(h); const f = await h.getFile(); loadText(await f.text(), f.name, f.lastModified);
    const read = async () => (await h.getFile()).text();
    const dirtyNow = () => document.querySelector('#btnEdit').classList.contains('dirty');
    const ta = document.querySelector('#editText'), out = {};
    // opslaan via de knop
    openEditor(0); ta.value = 'Eerste zin, aangepast.\n\nTweede zin.\n';
    document.querySelector('#editSave').click(); await __W(300);
    out.opgeslagen = await read(); out.dirty1 = dirtyNow();
    // alleen toepassen → dirty, bestand ongewijzigd
    openEditor(1); ta.value = ta.value.replace('Tweede', 'Andere'); document.querySelector('#editApply').click();
    out.dirty2 = dirtyNow(); out.ongewijzigd = (await read()).includes('Tweede');
    // automatisch herladen mag dit werk niet weggooien
    await __W(20); w = await h.createWritable(); await w.write('extern\n'); await w.close();
    dispatchEvent(new Event('focus')); await __W(300);
    out.werkBehouden = lines.some(l => l.text === 'Andere zin.');
    // opslaan na externe wijziging → vraagt bevestiging; nee = bestand blijft
    let gevraagd = ''; window.confirm = m => { gevraagd = m; return false; };
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true })); await __W(300);
    out.gevraagd = !!gevraagd; out.extern = await read();
    window.confirm = () => true;
    out.onthouden = (await idb('readonly', st => st.get('file')))?.name;
    await root.removeEntry('__prompter_test.md');
    return out;
  });
  eq(r.opgeslagen, 'Eerste zin, aangepast.\n\nTweede zin.\n', 'opgeslagen inhoud');
  eq([r.dirty1, r.dirty2, r.ongewijzigd, r.werkBehouden], [false, true, true, true], 'markering / niets weggegooid');
  eq([r.gevraagd, r.extern], [true, 'extern\n'], 'conflict: eerst vragen');
  eq(r.onthouden, '__prompter_test.md', 'bestand onthouden');
});

/* ---------------- los geopend (Android) ---------------- */
test('Zonder app.js (los geopend bestand): uitleg in plaats van dode knoppen', async () => {
  const html = await (await fetch('../index.html', { cache: 'reload' })).text();
  const f = document.createElement('iframe');
  f.srcdoc = html.replace('<head>', '<head><base href="' + new URL('../bestaat-niet/', location.href) + '">');
  const box = document.getElementById('frames'); box.innerHTML = ''; box.append(f);
  await new Promise(r => f.onload = r);
  await new Promise(r => setTimeout(r, 200));
  const d = f.contentWindow.document.getElementById('laadfout');
  ok(d, 'uitlegscherm verschijnt');
  ok(d.querySelector('a[href="https://vtuls39.github.io/prompter/"]'), 'link naar de online app');
});

test('Gewoon geladen: geen uitlegscherm', async ({ w }) => {
  await new Promise(r => setTimeout(r, 100));
  ok(!w.document.getElementById('laadfout'), 'geen laadfout bij normale start');
});

/* ---------------- runner ---------------- */
const out = document.getElementById('out');
window.__results = { done: false, passed: 0, failed: 0, tests: [] };

async function snapshot() {
  const ls = {};
  for (const k of ['prompter.settings', 'prompter.script']) ls[k] = localStorage.getItem(k);
  let handle;
  try {
    handle = await new Promise((res, rej) => {
      const r = indexedDB.open('prompter', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => { const q = r.result.transaction('kv').objectStore('kv').get('file'); q.onsuccess = () => res(q.result); q.onerror = rej; };
      r.onerror = rej;
    });
  } catch {}
  return async () => {
    for (const [k, v] of Object.entries(ls)) v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v);
    await new Promise(res => {
      const r = indexedDB.open('prompter', 1);
      r.onsuccess = () => { const st = r.result.transaction('kv', 'readwrite').objectStore('kv'); handle ? st.put(handle, 'file') : st.delete('file'); st.transaction.oncomplete = res; };
      r.onerror = res;
    });
  };
}

async function runAll() {
  document.getElementById('run').disabled = true;
  // altijd de nieuwste versie van de app testen (geen oude bestanden uit de cache)
  await Promise.all(['../', '../index.html', '../app.js', '../style.css'].map(u => fetch(u, { cache: 'reload' }).catch(() => {})));
  const restore = await snapshot();
  out.innerHTML = '';
  window.__results = { done: false, passed: 0, failed: 0, tests: [] };
  for (const t of tests) {
    const row = out.insertRow();
    row.innerHTML = '<td class="run">…</td><td></td>';
    row.cells[1].textContent = t.name;
    const t0 = performance.now();
    let err = null;
    try {
      const app = await freshApp();
      await t.fn(app);
    } catch (e) { err = e; }
    const ms = Math.round(performance.now() - t0);
    row.cells[0].className = err ? 'fail' : 'ok';
    row.cells[0].textContent = err ? '✗' : '✓';
    row.cells[1].insertAdjacentHTML('beforeend', ` <small style="color:#777">${ms} ms</small>`);
    if (err) { const pre = document.createElement('pre'); pre.textContent = err.message || String(err); row.cells[1].append(pre); }
    window.__results.tests.push({ name: t.name, ok: !err, error: err ? String(err.message || err) : null, ms });
    window.__results[err ? 'failed' : 'passed']++;
  }
  document.getElementById('frames').innerHTML = '';
  await restore();
  const r = window.__results;
  r.done = true;
  document.getElementById('summary').textContent = `${r.passed} geslaagd, ${r.failed} mislukt`;
  document.title = (r.failed ? '✗ ' : '✓ ') + `${r.passed}/${tests.length} — Prompter tests`;
  document.getElementById('run').disabled = false;
}
document.getElementById('run').onclick = runAll;

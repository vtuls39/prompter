# 🎬 Prompter

Gratis teleprompter die **met je stem meeloopt** en tegelijk je **audio opneemt**.
Eén web-app die werkt op Windows, Linux, Mac en Android — geen installatie, geen account, geen abonnement.

## Wat hij doet

- **Script uit een `.md`-bestand** (openen, slepen, of plakken/bewerken in de app)
- **Volgt je stem**: de regel die je nu moet lezen is gemarkeerd; zodra je hem hebt uitgesproken, springt de markering naar de volgende. Uitgesproken woorden kleuren mee.
  - verspreking, "ehm" of een woordje anders? Geen probleem
  - zin overgeslagen? Hij zoekt je terug
  - zin opnieuw begonnen (retake)? Hij springt mee terug
- **Audio-opname** met niveaumeter, pauze/hervat, en per take downloaden als **WAV** (werkt in elke editor: DaVinci Resolve, Premiere, CapCut, Audacity…) of het originele bestand
- **Ondertitels (.srt)** per take, gebaseerd op wanneer je elke zin uitsprak — upload ze naar YouTube
- **YouTube-hoofdstukken**: je `# koppen` worden tijdstempels (`0:00 Intro`, `1:23 …`) voor je videobeschrijving
- Ook modi **Vast tempo** (woorden/minuut) en **Handmatig** (pijltjes, clicker, klikken)
- **Spiegelen** voor teleprompter-glas, lettergrootte, breedte, leespositie, markeerkleur
- **Aftellen** voor de start, scherm blijft aan (wake lock), volledig scherm
- Werkt met een **presentatie-clicker** of Bluetooth-afstandsbediening (PageUp/PageDown)
- Bestand aangepast in je eigen editor? Bij terugkeren wordt het automatisch herladen (Chrome/Edge op desktop)
- **Zin aanpassen tijdens het opnemen**: dubbelklik (of houd vast) op een zin, of druk op `E`. De editor opent met die zin geselecteerd. **💾 Opslaan** (of `Ctrl+S`) schrijft het terug naar je originele .md-bestand (Chrome/Edge op Windows, Mac en Linux). Een geel bolletje bij ✏️ betekent: nog niet opgeslagen.

## Script-opmaak

```markdown
# Intro                      ← hoofdstuk (niet voorgelezen, wordt YouTube-hoofdstuk)
*Hook*                       ← ook een hoofdstuk: een regel die helemaal cursief
**1. Eerste punt**    ←   of helemaal vet is

> Kijk in de lens!           ← regie-notitie (klein, oranje, niet gevolgd)
(pauze)                      ← ook een regie-notitie: een regel tussen haakjes

Gewone tekst. Elke zin wordt een regel.
**Vetgedrukt** = nadruk.

---                          ← pauze / scheiding
<!-- dit zie je niet -->
```

In de instellingen kun je kiezen tussen *één zin per regel* of *de regels zoals ze in je bestand staan*. Schrijf je één gedachte per regel, kies dan het laatste.

## Sneltoetsen

| Toets | Actie |
|---|---|
| Spatie | start / pauze |
| ↓ / PageDown | volgende regel |
| ↑ / PageUp | vorige regel |
| Esc | stop (opname wordt bewaard) |
| Home / End | begin / einde |
| M | spiegelen |
| + / − | lettergrootte |
| [ / ] | tempo (modus vast tempo) |
| F | volledig scherm |
| E | huidige zin bewerken |
| Ctrl+S | opslaan in je .md-bestand |

Klik op een woord (als de prompter stilstaat) om vanaf daar te beginnen.

## Gebruiken

### Op Android: niet downloaden, maar de link openen
Open **https://vtuls39.github.io/prompter/** in Chrome en kies ⋮ → **App installeren**. Download de bestanden **niet**
om `index.html` vanuit Bestanden te openen: Android laat een los geopend bestand de rest van de app (`app.js`, `style.css`)
niet laden en geeft het geen toegang tot de microfoon. Je ziet dan wel knoppen, maar ze doen niets. De app laat in dat
geval een uitlegscherm zien met de link.

### Op je computer, direct
Dubbelklik `index.html` en open in **Chrome** of **Edge**. Werkt, maar de browser vraagt dan vaak opnieuw om microfoontoegang.

### Beste manier: gratis online zetten (ook voor Android)
Zet de map op **GitHub Pages** (gratis):
1. Maak een gratis GitHub-account en een nieuwe (publieke) repository, bv. `prompter`
2. Upload alle bestanden uit deze map (*Add file → Upload files*)
3. *Settings → Pages → Branch: main → Save*
4. Na een minuut staat hij op `https://<jouwnaam>.github.io/prompter/`

Open die link in Chrome (Android/desktop) of Edge en kies **Installeren / Toevoegen aan startscherm**.
Dan heb je een echte app met eigen icoon, die ook offline opent. Je scripts en opnames blijven op je eigen apparaat.

### Lokaal testen met Python
```
python -m http.server 8765
```
en open `http://localhost:8765`.

## Goed om te weten

- **Stemvolgen werkt in Chrome, Edge en Safari** (niet in Firefox en Brave). Kies daar *Vast tempo* of *Handmatig*.
- In Chrome/Edge gaat de spraakherkenning via de servers van Google/Microsoft: je hebt **internet nodig** en je stem wordt daarvoor verstuurd. De **opname zelf blijft lokaal**.
- **Twee spraakherkenners** (⚙ Instellingen → Spraakherkenning):
  - **Google** (in Chrome/Edge): het nauwkeurigst, heeft internet nodig.
  - **Eigen** ([Vosk](https://alphacephei.com/vosk/), Nederlands): draait op je eigen apparaat, je stem gaat nergens heen.
    De eerste keer wordt een taalmodel van ca. 40 MB geladen (liefst via wifi).
  - **Automatisch** (standaard): op een telefoon mét opname de eigen herkenner, anders Google. Android geeft de
    microfoon namelijk maar aan één app-onderdeel tegelijk: neemt Prompter op, dan hoort Google niets.
- **Luister-indicator** rechtsonder tijdens het stemvolgen: 🎙 groen = luistert, ↻ oranje = start opnieuw, ⚠ rood = werkt niet.
- **Android**: Chrome stopt de spraakherkenning na elke zin; Prompter start hem steeds automatisch opnieuw (je hoort soms een piepje). Loopt de markering toch niet mee, download dan bij de take **🩺 Diagnose** en stuur die mee. Als opnemen + stemvolgen tegelijk op jouw telefoon niet goed gaat, gebruik dan de telefoon als prompter en neem op met een losse recorder of je camera.
- **Op Android** kan de browser je originele bestand niet overschrijven. Je aanpassingen werken wel direct in de app; bewaar ze met **⬇ Download .md** of **Delen… → Dropbox**.
- Opnames staan **alleen in het geheugen** tot je ze downloadt. De app waarschuwt als je wilt sluiten met niet-opgeslagen takes.
- Ondertitel-tijden zijn een goede benadering (de spraakherkenning heeft ~0,5 s vertraging). YouTube kan ze ook zelf strak zetten via *Ondertitels → Transcript uploaden → automatisch synchroniseren*.

## Tests

Open `tests/` (lokaal: `http://localhost:8765/tests/`) en klik **▶ Tests starten**. De app wordt in een verborgen venster
nagelopen: script inlezen, stem volgen, ondertitels uitlijnen, opnemen, bewerken en opslaan. Je eigen script en instellingen
worden na afloop teruggezet.

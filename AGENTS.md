# Tascabile — istruzioni per gli assistenti AI

> **Leggere questo file prima di analizzare o modificare il progetto.**
> Criteri scelti dal proprietario il **21 dicembre 2026**. Il codice e lo stato Git restano la fonte di verità:
> se contraddicono questa guida, mostrarlo e correggere la guida.
> Storia dei lavori e motivi delle decisioni: [docs/CRONOLOGIA.md](docs/CRONOLOGIA.md). **Consultarla prima di
> toccare una fonte**, cercandone il nome: molti difetti e vicoli ciechi sono già documentati lì.

## 1. Il progetto

- Raccolta di estensioni per l'app di lettura **Paperback 0.9** (iPhone/iPad), in TypeScript con `@paperback/types` e `@paperback/toolchain`.
- Repository canonico: <https://github.com/DarkDragonkz/Tascabile>, autore `DarkDragonkz`. Non confonderlo con `DarkDragonkz/Paperback_Project`.
- Indirizzo da aggiungere in Paperback: <https://darkdragonkz.github.io/Tascabile>.
- **Obiettivo:** estensioni affidabili, veloci e facili da mantenere, con priorità a manga e scanlation in italiano.
- Conta l'esperienza **nell'app su iPhone**: un parser che compila, o una pagina che funziona sul PC, non è ancora una fonte funzionante.
- **Fuori ambito:** l'app Paperback stessa (navigazione, gestore download, client iOS).

## 2. Autonomia e pubblicazione

Quando il proprietario chiede una modifica, l'AI la porta fino in fondo **da sola**: modifica, controlli, commit, push e pubblicazione, salvo indicazione contraria nella richiesta. Una domanda o una richiesta di analisi non è una richiesta di modifica.

Percorso, con push diretto su `main` (niente PR):

1. Allinearsi a `origin/main` e controllare `git status`. Non includere nel commit modifiche locali di altri.
2. Fare la modifica e **aumentare la versione** di ogni estensione il cui comportamento cambia, compreso quello che arriva dal codice condiviso. Senza una versione nuova Paperback non propone l'aggiornamento.
3. Eseguire tutti i controlli del §6, **bundle compreso**. Se uno fallisce non si pubblica: con il push diretto la CI gira solo dopo, e un errore lascia `main` rotto.
4. **Rileggere in modo critico tutto il diff** prima del commit.
5. Commit e push su `main`.
6. **Controllare il deploy:** CI verde e versioni nuove in <https://darkdragonkz.github.io/Tascabile/versioning.json>. Se la CI fallisce, correggere subito.
7. Lasciare al proprietario una breve lista di cose da provare su iPhone. La prova avviene **dopo** la pubblicazione e non la blocca.

Serve comunque il sì del proprietario per: creare una nuova fonte (§3), eliminare codice storico, riattivare una fonte disabilitata, cambiare le lingue ammesse, usare comandi Git distruttivi o riscrivere la storia.

Il push pubblica le estensioni, **non** aggiorna il server del Network Gateway: se cambia `server/network-gateway/`, dirlo e indicare i passi da fare sul server.

## 3. Fonti

| Fonte | Codice | Note |
| --- | --- | --- |
| **MangaWorld** | `src/MangaWorld/` + `src/generic/` | Manga IT. Payload JSON `$MC`, con ripiego sull'HTML. |
| **GTOTheGreatSite, HastaTeam, HastaTeamDDT, LupiTeam, PhoenixScans, TuttoAnimeManga** | `src/<Nome>/` + `src/FansubGeneric/` | Fansub IT. Motore e versione condivisi (`basePbConfig.ts`); Home, impostazioni e filtri **indipendenti**. |
| **ShinobiScans, AnimeShinigami** | `src/<Nome>/` + `src/MadaraGeneric/` | Fansub IT su WordPress Madara: solo configurazione. |
| **JuinJutsu** | `src/JuinJutsu/` | Fansub IT, API FoOlSlide. Ricerca locale sul catalogo. Network Gateway opzionale. |
| **Niadd** | `src/Niadd/` | Manga IT, più BR/FR/RU dalle impostazioni. |
| **Batcave** | generata | Comics EN. Network Gateway opzionale. |
| **ReadComicsOnline** | generata | Comics EN. **Non è `ReadComicOnline`.** |
| *NineManga* | `src/NineManga/` | **Disabilitata** (`pbconfig.ts.disabled`): sito inaffidabile. |
| *ReadComicOnline* (senza *s*) | — | **Disabilitata:** sito offline. |

Sono **13 fonti attive**. Le versioni si leggono nei `pbconfig.ts`, non qui.

### Nuove fonti

L'AI può proporre siti, ma **la scelta è sempre del proprietario** e viene prima di scrivere codice. Un sito proposto deve essere:

- **in italiano** (altre lingue solo se le chiede il proprietario);
- **aggiornato di recente**, con capitoli nuovi;
- **senza Cloudflare** o altre verifiche da completare a mano;
- utile: con **serie che le fonti attuali non hanno**.

Per ogni proposta verificare dal vivo ricerca, scheda, capitoli, elenco completo delle pagine e immagini. Se il proprietario indica un sito che non rispetta un requisito, segnalarlo e lasciare a lui la decisione.

Già esclusi, da non riproporre senza un cambiamento verificato: MangaDex, MangaWorldAdult, AGC, NIF, Walpurgis, siti hentai, Niadd in inglese, spagnolo e tedesco. I motivi sono nella cronologia, punti 10 e 13.

## 4. Architettura

- Ogni fonte ha `src/<Nome>/main.ts`, `pbconfig.ts` e `static/icon.png`.
- `src/common/`: funzioni davvero generiche (`requestCache`, `discover`, `badges`, `networkGateway`).
- `src/generic/` è il motore di **MangaWorld**, non un livello universale.
- `server/network-gateway/`: server Node 24 opzionale, a uso personale. Contratto e sicurezza in [docs/NETWORK_GATEWAY.md](docs/NETWORK_GATEWAY.md), collaudo in [docs/NETWORK_GATEWAY_TESTING.md](docs/NETWORK_GATEWAY_TESTING.md).
- `tests/` e `fixtures/`: test offline e pagine catturate. `tests/runtime.test.mjs` esegue le estensioni nel runtime ufficiale: usarlo per interceptor, limitatori, cookie e Cloudflare.
- **Comics generati:** `src/Batcave/`, `src/ReadComicsOnline/` e `src/utils/mmrcms/` sono creati da `npm run sync:comics` a partire da `Nicartjay/PaperbackExt`, bloccato al commit `a6ef7b8f4f96b37327ab27429fdea7f9e5d8a658`, ed esclusi da Git. Le modifiche, versioni comprese, vanno fatte **negli script** (`scripts/customize-comic-readers.mjs`, `scripts/finalize-comic-readers.mjs`): quelle ai file generati si perdono.
- `_reference_repos/`: materiale di studio locale, mai committato né importato. Vedi [docs/RIFERIMENTI_UPSTREAM.md](docs/RIFERIMENTI_UPSTREAM.md).

## 5. Regole tecniche

- **Non perdere i dati degli utenti:** mantenere ID di fonti, manga e capitoli, chiavi `Application.getState`, preferenze e filtri salvati.
- Limitatore e interceptor devono avere **ID diversi**: con lo stesso ID uno dei due viene rimosso.
- Un errore HTTP, una pagina di errore o un formato cambiato devono diventare un errore leggibile, mai una lista o un lettore vuoto.
- L'elenco delle pagine deve essere completo e ordinato, e viene dal sito: nessun URL inventato.
- Paperback mostra già il numero del capitolo: il titolo contiene solo il titolo vero.
- Immagini in HTTPS, con `Referer` e `User-Agent` adatti; non ridurne la qualità.
- Niente raffiche di richieste. Preferire correzioni mirate; non riscrivere un parser stabile.
- Non aggirare i controlli anti-bot basati sul `Referer` (caso Niadd, cronologia punto 10). Per Cloudflare si usano la verifica manuale nell'app o il Network Gateway, se configurato.
- Nessun segreto nei file versionati: token, cookie, HAR, indirizzi del server del proprietario.
- Conservare note SPDX e attribuzioni: il progetto è MIT, il codice MangaWorld è **GPL-3.0-or-later** (`THIRD_PARTY_NOTICES.md`).

## 6. Controlli

Node.js **24**. Prima di ogni pubblicazione:

```bash
npm install
npm run test
```

`npm run test` esegue sync dei Comics, test offline, TypeScript, lint, formato e bundle. `npm run check` è la versione senza sync né bundle, usata dal pre-push. `npm run test:sync-repro` verifica che il sync dia sempre lo stesso risultato: eseguirlo se cambiano gli script dei Comics.

- `npm run lint` e `npm run format` **riscrivono i file**; per controllare soltanto usare `lint:check` e `format:check`.
- `package-lock.json` deve restare allineato a `package.json`: la CI usa `npm ci`.
- `overrides` in `package.json` impone versioni sicure di `parse5` e `css-what`. Toglierlo quando `cheerio` le adotterà da solo.
- Pacchetti `@paperback/*`: il tag npm `latest` punta a una vecchia alpha, ignorarlo. Prima di aggiornarli verificarne la compatibilità.
- Aggiungere test e fixture quando servono a coprire il comportamento modificato. Se una prova è solo simulata, dirlo.

Sul PC Windows del proprietario:

- se `npm` dice che `node` non è riconosciuto, il PATH di sistema contiene una virgoletta di troppo (`C:\Program Files\PowerShell\7"`). Per la sessione in corso: `$env:Path = $env:Path -replace '"',''`;
- `npm ci` può fallire se VS Code tiene aperto `oxfmt`: usare `npm install`;
- il sync dei Comics può ricevere un 403 per il limite anonimo di GitHub: serve `GITHUB_TOKEN`.

## 7. Punti ancora aperti

- **Prova su iPhone** delle 13 fonti: Home, ricerca, scheda, capitoli, lettore e immagini.
- **Hasta Team e DDT:** percorso Cloudflare completo mai provato su iPhone (banner, verifica, cookie riusati).
- **Niadd:** dal PC i link del lettore rimandano alla home, causa sconosciuta. Provare su iPhone prima di decidere se disattivarla.
- **MangaWorld:** confermare su iPhone *In tendenza*, filtri e lettore completo.
- **BatCave e Network Gateway:** confermare su iPhone; provare la rotta immagini con Docker e Caddy reali da Tascabile E-Ink.

Togliere un punto quando il proprietario conferma la prova.

## 8. Come lavorare e riferire

1. Leggere la richiesta, `git status`, questa guida e la cronologia della fonte interessata.
2. Capire la causa dai dati (fixture, log, risposte reali) prima di correggere.
3. Fare la modifica più piccola che risolve il problema, poi seguire il §2.
4. Aggiungere un punto in fondo a [docs/CRONOLOGIA.md](docs/CRONOLOGIA.md) per i lavori rilevanti; aggiornare questo file solo se cambiano regole, fonti o punti aperti, e `README.md` se cambia qualcosa per gli utenti.

**Risposte al proprietario:** in italiano, prima un riassunto breve e semplice (cosa è cambiato, cosa provare, cosa resta aperto), poi una sezione separata con i dettagli tecnici. Distinguere sempre ciò che è stato verificato da ciò che non lo è: una CI verde non è una prova su iPhone.

# Verifica del Network Gateway

## Test automatici

Usa Node.js 24 dalla radice del repository.

```bash
npm run test               # sync Comics, suite completa, TypeScript, lint, formato, bundle
npm run test:gateway       # backend: catalogo e sessioni delle fonti
node --test --test-name-pattern="Gateway" tests/runtime.test.mjs   # client Juin Jutsu e BatCave
npm run test:sync-repro    # due sync Comics consecutivi con SHA-256 identici (rete GitHub)
```

Nessun test automatico usa la rete reale. Il backend riceve richieste HTTP vere su loopback; il tratto TLS verso la fonte è sostituito da un’origine locale (il pinning dell’indirizzo resta verificato) e FlareSolverr da un servizio locale che risponde come la sua API. Il client gira nel runtime Node ufficiale di Paperback (`@paperback/runtime-polyfills`) con il codice BatCave generato dal sync.

| Gruppo | File | Copertura |
| --- | --- | --- |
| T1 registro | `tests/network-gateway-sources.test.mjs` | Host, metodi e percorsi non consentiti → `400` senza contattare la fonte; percorsi BatCave reali inoltrati con body, User-Agent e cookie della sessione; fonte sconosciuta o non abilitata → `404 UNKNOWN_SOURCE`; `/v1/status` con `sources`. |
| T2 rilevamento | idem | Cloudflare `403` ("Just a moment", `cf-ray`, `cf-mitigated`), pagina intermedia DLE (18 KB, `noscript` in russo, senza `<title>`), proof-of-work, redirect a `/_c`, pagina vera e JSON non segnalati. |
| T3 rinnovo | idem | 10 richieste concorrenti a sessione fredda = 1 chiamata a FlareSolverr con i parametri del registro; sessione scaduta rinnovata una volta e ogni richiesta ripetuta una sola volta; falso successo del warm-up rifiutato; cooldown di 60 s con `Retry-After`; FlareSolverr in errore, URL finale estraneo, solver irraggiungibile; nessun solver → `HUMAN_VERIFICATION_REQUIRED`. |
| T4 sicurezza | idem | Indirizzi privati e speciali della fonte rifiutati prima della connessione; redirect al massimo 3 e solo sulla stessa fonte in HTTPS; header fuori whitelist scartati; nessun `Set-Cookie`, cookie o header interno verso il client o nei log; limite di 4 MiB anche dopo gzip; tipi binari rifiutati; status del sito passati ai parser; envelope troppo grandi o non JSON. |
| Trasporto curl | `tests/curl-transport.test.mjs` | Con un finto curl (`tests/helpers/fake-curl.mjs`, nessuna rete): `--disable` primo, `--resolve` con l’IP verificato (IPv6 tra parentesi), `--proto =https`, `--http2`, nessun `-L`; argv senza cookie, body o User-Agent; config su stdin con escape; status, header, `Set-Cookie` multipli, blocchi 1xx, redirect restituito; IP privati rifiutati senza avviare curl; header con a capo rifiutati; mappa dei codici di uscita; kill su abort e su limite di byte senza processi residui; `curl --version`. |
| Header delle sessioni | `tests/network-gateway-sources.test.mjs` | `Origin` solo con `POST`; dopo un ripiego su HTTP/1.1 con verifica, una ripetizione senza header di navigazione e senza rinnovo; `sourceTransport` in `/v1/status`. |
| T5 client BatCave | `tests/runtime.test.mjs` | Gateway spento, attivo senza connessione o configurato ma spento: nessuna richiesta al gateway, banner nativo. Gateway attivo: incapsulamento in `POST /v1/sources/batcave/fetch`, risposta ricostruita per Home, scheda e `reader/getChapterData`, UTF-8 anche senza `TextEncoder`. Fallback con `CloudflareError` per verifica, token rifiutato, solver fermo, 5xx, risposta non valida, HTML del proxy, trasporto irraggiungibile e timeout; pausa di 30 s; token mai inviato al sito; redirect con il token annullati; diagnosi dello stato. |
| T6 riproducibilità | `npm run test:sync-repro` | Due `npm run sync:comics` con SHA-256 identici per `src/Batcave/`, `src/ReadComicsOnline/` e `src/utils/mmrcms/`. |

Il catalogo Juin Jutsu resta coperto da `tests/network-gateway.test.mjs` e dai test `Juin Gateway` di `tests/runtime.test.mjs`. Il polyfill espone la registrazione del gestore redirect ma non lo invoca durante il trasporto: i test richiamano direttamente il gestore registrato.

Per validare le configurazioni, da `server/network-gateway` con Compose e Caddy disponibili (la rete esterna deve esistere: `docker network create tascabile-net`):

```bash
docker compose config --quiet
caddy adapt --config Caddyfile.example --adapter caddyfile --validate
caddy adapt --config Caddyfile.ddns.example --adapter caddyfile --validate
```

La build dell’immagine (`docker compose build`) installa curl e ca-certificates da Debian trixie; nel container `docker compose exec gateway curl --version` deve riportare la stessa versione di `sourceTransport`.

Il benchmark ripetibile del catalogo usa dati sintetici via TLS su loopback: `node server/network-gateway/benchmark.mjs` dalla radice con Node 24 e OpenSSL (`TASCABILE_BENCH_OPENSSL` se OpenSSL è fuori dal `PATH`).

## Integrazione reale BatCave

`server/network-gateway/smoke-batcave.mjs` va lanciato sul server, con il gateway avviato (`GATEWAY_SOURCES=batcave`, `GATEWAY_FLARESOLVERR_URL` impostato). Fa solo letture: legge il token dal file senza stamparlo e non mostra valori di cookie, token o URL completi.

```bash
cd "$HOME/tascabile-network-gateway"
sudo SMOKE_TOKEN_FILE=.env.gateway-token node smoke-batcave.mjs
# opzionali: SMOKE_GATEWAY=http://127.0.0.1:8787 SMOKE_SOLVER=http://127.0.0.1:8191/v1 SMOKE_QUERY=batman
```

Misura e stampa, nell’ordine:

1. stato della fonte sul gateway e `sourceTransport` (versione di curl e OpenSSL);
2. Home: status, `<title>`, tempo (include il primo rinnovo se la sessione era vuota);
3. una ricerca e il numero di serie trovate;
4. la scheda della prima serie e il numero di capitoli;
5. `reader/getChapterData` del primo capitolo: numero di immagini e host;
6. la prima immagine scaricata **senza cookie**, con e senza `Referer`: status, tipo e `cf-mitigated`;
7. metriche della sessione, età dei cookie e durata media dei rinnovi;
8. un rinnovo separato chiesto direttamente a FlareSolverr con gli stessi parametri: durata, titolo, e per ogni cookie solo nome, dominio e durata residua.

Restano da fissare con questi dati: la durata reale dei cookie, se le immagini di `img.batcave.biz` richiedono la sessione (oggi restano native) e se `reader/getChapterData` accetta gli stessi cookie. Riporta i risultati nella cronologia di `AGENTS.md` senza nomi di host o indirizzi personali.

## Prove iPhone

Genera il bundle con `npm run test`, poi usa `npm run serve` per aggiungere l’URL di prova a Paperback. Per passare alla rete mobile, installa prima la build.

| Prova | Risultato atteso |
| --- | --- |
| BatCave `1.4.12.10`, gateway spento (stato pulito o upgrade) | Sezione **Avanzate – Network Gateway (opzionale)** presente e spenta. Home, ricerca, scheda e lettore come prima; banner di verifica quando il sito lo chiede. Nessuna richiesta nei log del gateway. |
| Gateway acceso in Wi-Fi | **Verifica connessione** → *Gateway raggiungibile, fonte abilitata*. Home, ricerca, scheda e lettura di un capitolo senza banner. Il primo caricamento dopo un riavvio del gateway può richiedere qualche secondo in più. |
| Gateway acceso in 5G | Come in Wi-Fi. |
| Gateway spento a metà sessione | Dal toggle: le richieste successive tornano native, con il banner se il sito lo chiede. Con il container fermato: dopo il timeout la stessa richiesta torna nativa, poi 30 s senza tentativi verso il gateway. |
| FlareSolverr fermato | Con la sessione ancora valida le pagine continuano ad arrivare; alla prima verifica il gateway risponde `SOLVER_UNAVAILABLE`, poi `SOLVER_COOLDOWN`, e Paperback mostra il banner. |
| Token errato | Stato *Token rifiutato dal gateway*; le pagine arrivano per la via nativa. |
| Riavvio di Paperback | Origine, token e toggle conservati; la diagnosi risponde come prima. |
| Juin Jutsu | Comportamento invariato: catalogo via gateway solo con upstream autorizzato configurato. |

Per ogni prova registra versione dell’app e della fonte, ora, rete, modalità, operazione, esito, eventuali codici di errore e le metriche di `/v1/metrics` dall’host. Condividi solo log privi di token, cookie e indirizzi personali. Restano da verificare su dispositivo il trasporto e la persistenza iOS dello stato sicuro, la build Docker su Linux e la raggiungibilità effettiva dell’ingresso.

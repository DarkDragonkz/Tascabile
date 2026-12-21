# Tascabile Network Gateway

Il gateway è un servizio personale, opzionale e spento per impostazione predefinita. Non esiste un indirizzo predefinito: finché nelle impostazioni di una fonte non sono salvati un’origine HTTPS e un token, la fonte non invia nessuna richiesta al gateway e si comporta come prima, banner di verifica compreso.

Il gateway offre due funzioni indipendenti.

| Funzione | Fonte | Abilitazione sul server |
| --- | --- | --- |
| **Catalogo autorizzato** `GET /v1/juinjutsu/catalog` | Juin Jutsu Team (catalogo e ricerca locale) | `GATEWAY_CATALOG_URL` verso un endpoint FoOlSlide autorizzato. Il progetto oggi non ne dispone. |
| **Sessione della fonte** `POST /v1/sources/{id}/fetch` | BatCave (prima fonte del registro) | `GATEWAY_SOURCES=batcave` e, per rinnovare i cookie, `GATEWAY_FLARESOLVERR_URL`. |

Con la sessione della fonte il gateway scarica le pagine HTML e JSON della fonte con richieste HTTPS normali e un cookie jar in memoria. Quando la fonte risponde con una verifica (Cloudflare o la protezione anti-bot del sito), il gateway apre la pagina della fonte con [FlareSolverr](https://github.com/FlareSolverr/FlareSolverr), conserva i cookie e lo User-Agent ottenuti e ripete una sola volta la richiesta. FlareSolverr serve solo a ottenere e rinnovare i cookie: le pagine passano poi da un client HTTP normale con lo stesso User-Agent e dallo stesso IP. Se qualcosa fallisce, Paperback ripete la stessa richiesta per la via nativa e mostra il banner come senza gateway.

```mermaid
flowchart LR
    A[Paperback 0.9] --> B[BatCave]
    B -->|Gateway spento, errore o pausa| N[Rete nativa Paperback e banner]
    B -->|Pagine e API di batcave.biz| C[Client gateway]
    B -->|Immagini| N
    C -->|HTTPS e token Bearer| P[Caddy]
    P -->|Loopback host| G[Network Gateway]
    G -->|HTTPS, IP pubblico verificato, cookie jar| S[batcave.biz]
    G -.->|Solo rinnovo dei cookie, rete Docker privata| F[FlareSolverr]
    F -.-> S
    A --> J[Juin Jutsu Team]
    J -->|Solo catalogo e ricerca| C
    G -->|HTTPS, host fisso| U[Catalogo FoOlSlide autorizzato]
```

Il backend usa TypeScript e i moduli HTTP, TLS, DNS, zlib e crypto di Node 24, senza dipendenze. I file principali sono in `server/network-gateway/`.

| File | Contenuto |
| --- | --- |
| `server.ts` | Rotte, autenticazione, rate limit, lettura dell’envelope, metriche e log. |
| `sources.ts` | Registro delle fonti e validazione delle richieste del client. |
| `session.ts` | Cookie jar, User-Agent, rinnovo single-flight, cooldown, redirect, limiti di concorrenza. |
| `challenge.ts` | Riconoscimento di verifiche Cloudflare e pagine intermedie del sito, validazione della pagina di warm-up. |
| `solver.ts` | Client FlareSolverr (`request.get`). |
| `curl-transport.ts` | Trasporto delle sessioni delle fonti: curl dell’immagine, con DNS e controllo degli IP in Node e connessione solo all’indirizzo verificato. |
| `https-provider.ts`, `upstream.ts` | Trasporto HTTPS di Node verso IP pubblici verificati: catalogo Juin Jutsu (`https-provider.ts`) e trasporto sostituibile nei test delle sessioni (`upstream.ts`). |
| `catalog.ts` | Validazione del catalogo FoOlSlide di Juin Jutsu. |

Lato Paperback, `src/common/networkGateway.ts` contiene la connessione condivisa (`GatewayConnection`), il catalogo di Juin Jutsu (`NetworkGateway`) e il trasporto delle fonti (`SourceGateway`). `src/common/networkGatewayForm.ts` contiene la sezione **Avanzate – Network Gateway (opzionale)** delle impostazioni.

## Contratto HTTP

| Operazione | Autenticazione | Risposta `200` |
| --- | --- | --- |
| `GET /healthz`, `HEAD /healthz` | Pubblica | `GET` restituisce `{"ok":true}`. |
| `GET /v1/status` | Bearer | `{"ok":true,"catalogEnabled":false,"sources":[{"id":"batcave","enabled":true,"solverConfigured":true}]}`. `sources` elenca tutte le fonti del registro: `enabled` vale `true` se la fonte è in `GATEWAY_SOURCES`. `sourceTransport` riporta curl e libreria TLS (per esempio `"curl 8.14.1 OpenSSL/3.5.9"`) quando c’è almeno una fonte abilitata, altrimenti `null`. |
| `GET /v1/juinjutsu/catalog?page=1` | Bearer | `{"comics":[...]}`, pagine da `1` a `20`, al massimo 30 record. |
| `POST /v1/sources/{id}/fetch` | Bearer | Vedi sotto. |
| `POST /v1/sources/{id}/image` | Bearer | L’immagine (`image/jpeg`, `png`, `webp`, `gif`, `avif`), vedi sotto. |
| `GET /v1/metrics` | Bearer | Contatori del catalogo (`requests`, `failures`, `attempts`, `cacheHits`, `coalesced`, `inFlight`) e `sources.{id}` con `requests`, `challenges`, `renewalsOk`, `renewalsFailed`, `renewalAvgMs`, `cookieAgeSeconds`, `inFlight`. |

### `POST /v1/sources/{id}/fetch`

Richiesta con `Content-Type: application/json` e `Content-Length` (massimo 64 KiB, niente `chunked` né `Expect`):

```json
{
  "method": "GET",
  "url": "https://batcave.biz/search/batman",
  "headers": { "accept": "text/html" },
  "body": null
}
```

- `method`: `GET` o `POST`, ammesso solo se il registro lo consente per quel percorso.
- `url`: HTTPS, porta 443, senza credenziali né IP letterali, host e percorso del registro. Il frammento viene scartato.
- `headers`: sono inoltrati solo `Content-Type`, `Accept`, `X-Requested-With` e `Referer` (solo se punta alla stessa fonte). Gli altri vengono scartati. Cookie, User-Agent e header `sec-fetch-*` li imposta il gateway.
- `body`: stringa fino a 16 KiB solo per `POST`, altrimenti `null`.

Risposta:

```json
{
  "status": 200,
  "url": "https://batcave.biz/search/batman",
  "headers": { "content-type": "text/html; charset=utf-8" },
  "body": "<!DOCTYPE html>…"
}
```

`status` è lo status della fonte dopo gli eventuali redirect: un `404` del sito arriva al parser come `404`, non come errore del gateway. `url` è l’indirizzo finale. Il corpo è testo UTF-8 fino a 4 MiB (HTML, JSON, XML, JavaScript). Le immagini e gli altri contenuti binari restano sulla rete nativa. Il client non riceve mai cookie, `Set-Cookie` o altri header della fonte.

| Status | Valori di `error` |
| --- | --- |
| `400` | `INVALID_REQUEST`: envelope non valido, host, metodo o percorso fuori dal registro. |
| `401` | `UNAUTHORIZED` |
| `403` | `HUMAN_VERIFICATION_REQUIRED` (verifica ancora presente dopo il rinnovo, warm-up non valido o FlareSolverr non configurato), `ACCESS_DENIED` (la fonte risolve verso indirizzi non pubblici). |
| `404` | `NOT_FOUND`, `UNKNOWN_SOURCE` (fonte assente dal registro o non abilitata). |
| `413` | `UPSTREAM_TOO_LARGE` |
| `429` | `RATE_LIMITED` |
| `500` | `INTERNAL_ERROR` |
| `502` | `UPSTREAM_INVALID`, `UPSTREAM_REDIRECT`, `UPSTREAM_UNAVAILABLE` |
| `503` | `BUSY`, `CATALOG_DISABLED`, `UPSTREAM_RATE_LIMITED`, `SOLVER_UNAVAILABLE`, `SOLVER_COOLDOWN` (con `Retry-After`) |
| `504` | `UPSTREAM_TIMEOUT` |

### `POST /v1/sources/{id}/image`

Per i client la cui impronta TLS viene respinta anche sulle immagini (KOReader sul Kindle,
provato il 30/11/2026 con Tascabile E-Ink: `img.batcave.biz` risponde con la verifica). Stesse
regole dell’envelope di `/fetch` (JSON, `Content-Length`, massimo 64 KiB), corpo
`{"url": "https://…"}` e nessun altro campo.

- L’URL deve rispettare le regole `images` della fonte nel registro (host esatto, HTTPS, porta
  443, nessun IP letterale, credenziali o `..`). Fonti senza `images` non hanno questa rotta.
- Stessa sessione delle pagine: cookie e User-Agent di FlareSolverr, rinnovo e un solo nuovo
  tentativo se l’immagine risponde con una verifica. Header da immagine (`sec-fetch-dest: image`,
  `Referer` della fonte).
- Risposta `200`: i byte dell’immagine con il loro `Content-Type`, `Cache-Control: no-store`.
  Solo tipi immagine, fino a 12 MiB; redirect solo verso URL ammessi dalle stesse regole.
- Errori JSON come `/fetch`: `400 INVALID_REQUEST`, `404 NOT_FOUND` (immagine assente sul
  sito), `413 UPSTREAM_TOO_LARGE`, `502 UPSTREAM_INVALID` (non è un’immagine), `403
  HUMAN_VERIFICATION_REQUIRED`, ecc.
- Limite di richieste separato da quello delle pagine (raffica di 48, 300 al minuto), perché
  un capitolo sono decine di immagini. Log `source_image` con sola fonte, status ed esito.
- `/v1/status` riporta `images: true` per le fonti con questa rotta; `/v1/metrics` conta
  `images` per fonte.

## Registro delle fonti

Il registro è configurazione del server (`server/network-gateway/sources.ts`): il client indica soltanto l’ID della fonte e l’URL, mai host, destinazione del warm-up o parametri del solver. Ogni voce definisce:

| Campo | BatCave |
| --- | --- |
| `hosts` | `batcave.biz` (il codice dell’estensione non usa `www.`) |
| `rules` | `GET /`, `/page/N`; `GET`/`POST /comix/[page/N/]`; `GET /search/<testo>[/page/N/]`; `GET`/`POST /ComicList/y[from]=…/y[to]=…/[page/N/]`; `GET /<id>-<slug>.html`; `POST /engine/ajax/controller.php?mod=api&action=reader/getChapterData` |
| `warmUpUrl`, `waitInSeconds` | `https://batcave.biz/`, `5` |
| `headers` | `Referer`, `Accept`, `Accept-Language` e `sec-fetch-*` come l’estensione nativa (la ricerca del sito rifiuta richieste senza `sec-fetch-*`); `Origin` solo con `POST`, come fa Chrome. |
| `validPage` | `<title>` che contiene `BatCave.biz` |
| `challengeMarkers`, `challengePaths` | Pagina proof-of-work DLE (`"POST", "/_v"`, `pow_nonce`), avviso JavaScript della protezione del sito, percorso `/_c` |
| `images` | `img.batcave.biz` `/img/<n>/<id>/<cap>/<pag>-<hash>.<jpg\|png\|webp\|gif>[?s=…]` (pagine del lettore); `batcave.biz` `/uploads/….<jpg\|png\|webp\|gif>` (copertine) |

**Aggiungere una fonte** (Read Comics Online, Niadd, Hasta Team…):

1. Lato server, una voce in `SOURCE_REGISTRY` con host, regole ricavate dalle richieste reali dell’estensione, warm-up, marker positivo e marker delle pagine intermedie; poi l’ID in `GATEWAY_SOURCES`.
2. Lato client, un’istanza `new SourceGateway("<id>", ["<host>"])` e tre punti: le chiamate `Application.scheduleRequest(...)` delle pagine diventano `gateway.schedule(...)`, l’interceptor della fonte lascia passare `gateway.isGatewayRequest(request)` senza modificarla, le impostazioni includono `NetworkGatewayControls`. Per i Comics generati la patch va negli script di sync (`scripts/finalize-comic-readers.mjs`), come per BatCave. I parser non cambiano.
3. Fixture della pagina vera e di quella intermedia, test del registro e del client, voce nella matrice iPhone.

## Perché curl

Le pagine delle fonti escono con il **curl dell’immagine** (`node:24-trixie-slim`), non con il client HTTPS di Node. Cloudflare valuta l’impronta TLS del client: con gli stessi cookie e lo stesso User-Agent ottenuti da FlareSolverr, la risposta cambia secondo chi fa la richiesta.

| Client | Esito con cookie e User-Agent di FlareSolverr |
| --- | --- |
| Node 24 (`https`, `http2`, anche con ALPN solo `http/1.1`) | 403 "Just a moment…" di Cloudflare |
| curl 7.88 con OpenSSL 3.0 (Debian bookworm) | 403 Cloudflare |
| curl 8.14 con OpenSSL 3.5 (Debian trixie) | 200, pagina vera, sia in HTTP/2 sia in HTTP/1.1 |
| curl 8.x, HTTP/1.1 con gli header di navigazione (`sec-fetch-*`, `Origin`) | 403 Cloudflare; gli stessi header in HTTP/2 passano |

Per questo il gateway usa sempre `--http2`. Se la connessione ripiega su HTTP/1.1 e la risposta è una verifica, ripete una volta la richiesta senza `sec-fetch-*` e `Origin`.

Il trasporto (`curl-transport.ts`) conserva i controlli del trasporto Node:

- risoluzione DNS e rifiuto degli indirizzi non pubblici in Node, prima di avviare curl;
- `--resolve <host>:443:<ip verificato>`: curl si collega solo a quell’indirizzo, mentre SNI e verifica del certificato restano sul nome;
- `--disable` come primo argomento (nessun `.curlrc`), `--no-netrc`, `--noproxy '*'`, ambiente vuoto, nessuna shell;
- `--globoff`: le parentesi quadre dei percorsi (`/ComicList/y[from]=…`) sono testo, non un intervallo di URL da scaricare;
- `--proto =https`, `--tlsv1.2`, `--compressed`, `--max-filesize` di 4 MiB, `--connect-timeout` e `--max-time` dal budget residuo, nessun `-L` (i redirect restano al ciclo della sessione);
- URL, cookie, User-Agent, header e body passano su stdin (`--config -`), mai negli argomenti, che sono visibili in `/proc`;
- nessun file: niente cookie jar di curl, il jar resta in memoria nel gateway;
- limite di byte anche in lettura dello stdout; abort o timeout uccidono il processo;
- codici di uscita: 6 e 7 → `UPSTREAM_UNAVAILABLE` (transitorio), 28 → `UPSTREAM_TIMEOUT`, 35/58/59/60 (TLS) → `UPSTREAM_UNAVAILABLE`, 63 → `UPSTREAM_TOO_LARGE`, altri → `UPSTREAM_UNAVAILABLE`.

All’avvio, se `GATEWAY_SOURCES` non è vuoto, il gateway esegue `curl --version`, registra versione di curl e libreria TLS e rifiuta di partire se curl manca. Il catalogo Juin Jutsu continua a usare il client HTTPS di Node.

L’esito dipende dall’impronta TLS di curl e OpenSSL: **ricostruisci l’immagine quando Debian aggiorna curl o OpenSSL** (`docker compose build --pull`) e ripeti lo smoke test. Se Cloudflare torna a rifiutare il client, `sourceTransport` in `/v1/status` aiuta a confrontare le versioni.

## Sessione e rinnovo

1. Al primo uso, o dopo un riavvio, la sessione è vuota: il gateway chiede subito a FlareSolverr `{"cmd":"request.get","url":<warm-up>,"maxTimeout":60000,"waitInSeconds":5}`.
2. La risposta di FlareSolverr è accettata solo se l’URL finale è della fonte, lo status è `200`, il marker positivo è presente e la pagina non è una verifica. Senza attesa FlareSolverr può riportare `ok` e `200` su una pagina intermedia del sito senza `<title>`: è un falso successo e viene rifiutato. Il gateway non usa le sessioni di FlareSolverr.
3. Il gateway conserva solo i cookie dei domini della fonte e lo User-Agent di FlareSolverr, e li usa per tutte le richieste successive. Aggiorna il jar con i `Set-Cookie` della fonte. Niente su disco: un riavvio comporta un nuovo rinnovo.
4. Una richiesta che incontra una verifica (403/429/503 di Cloudflare con `cf-ray` o pagina "Just a moment", header `cf-mitigated: challenge`, pagina intermedia piccola senza titolo con solo un avviso JavaScript, marker configurati, redirect verso un percorso di verifica) avvia un rinnovo e viene ripetuta **una sola volta**. Se il jar è già stato rinnovato da un’altra richiesta nel frattempo, la richiesta viene solo ripetuta con i cookie nuovi.
5. Un solo rinnovo alla volta per fonte (le richieste concorrenti lo condividono) e uno solo alla volta su tutto il gateway. Dopo un rinnovo fallito, o se la fonte rifiuta anche i cookie appena rinnovati, per 60 secondi il gateway non richiama FlareSolverr: le richieste che ne avrebbero bisogno ricevono `SOLVER_COOLDOWN`, le altre continuano con la sessione in uso.
6. Chi aspetta un rinnovo non occupa uno dei 4 posti della fonte e non consuma il timeout della coda: riceve la pagina quando il rinnovo finisce. Il rinnovo prosegue anche se il client rinuncia, e serve alle richieste successive.
7. La scadenza dei cookie di FlareSolverr si legge dal campo `expiry` di WebDriver (`expires` nelle versioni vecchie).

| Limite | Valore |
| --- | --- |
| Corpo della fonte | 4 MiB dopo la decompressione (gzip, deflate, br) |
| Timeout di una richiesta normale | `GATEWAY_FETCH_TIMEOUT_MS`, default 10 s, redirect compresi |
| Timeout del rinnovo | 75 s, attesa del turno compresa |
| Redirect | Al massimo 3, solo verso host della stessa fonte in HTTPS; `303` e `301`/`302` dopo `POST` diventano `GET` |
| Concorrenza | 4 richieste per fonte con coda di 32 (attese del rinnovo comprese), 1 rinnovo globale con coda di 16 |
| Rate limit | Quello esistente sul token: raffica di 24, 120 richieste al minuto |

Il client BatCave aspetta il gateway fino a 45 secondi (il primo caricamento può includere un rinnovo), poi ripete la richiesta nativamente. Un rinnovo può arrivare a 75 secondi: il limite del client è più basso di proposito, per non raddoppiare l’attesa quando il gateway non risponde, e il rinnovo già avviato serve alle richieste seguenti.

Ogni errore del gateway fa ripetere la richiesta nativamente. Gli errori che riguardano il gateway o la sessione (token rifiutato, fonte non abilitata, verifica, solver fermo, limite di richieste, timeout del client, risposta non valida) mandano anche le richieste successive per la via nativa per 30 secondi. Quelli che riguardano un solo indirizzo (`INVALID_REQUEST`, `ACCESS_DENIED`, `UPSTREAM_UNAVAILABLE`, `UPSTREAM_TIMEOUT`, `UPSTREAM_INVALID`, `UPSTREAM_REDIRECT`, `UPSTREAM_TOO_LARGE`) no: la richiesta dopo passa di nuovo dal gateway.

## Sicurezza

| Rischio | Controllo |
| --- | --- |
| Proxy aperto | Host, metodi e percorsi solo dal registro. URL con credenziali, porte diverse da 443, IP letterali, `http:` o host fuori registro rispondono `400` senza contattare la fonte. Gli header del client passano solo da una whitelist. |
| SSRF e DNS rebinding | Ogni richiesta verso una fonte risolve A e AAAA in Node, rifiuta la risposta se un indirizzo è privato, speciale o riservato, e curl si collega solo all’indirizzo verificato (`--resolve`) validando il certificato per il nome della fonte (TLS 1.2+). I redirect sono validati con lo stesso registro. |
| Processo curl | Nessuna shell, ambiente vuoto, `--disable`, `--noproxy '*'`, solo `https`, nessun redirect seguito. Segreti solo su stdin. Header con a capo rifiutati prima di avviare curl. Processo terminato su abort, timeout o superamento del limite. |
| FlareSolverr | Unica destinazione non pubblica consentita, da configurazione (`GATEWAY_FLARESOLVERR_URL`). Il client non può scegliere URL di warm-up, comandi o parametri: un envelope con campi estranei è `400`. FlareSolverr resta pubblicato solo su `127.0.0.1:8191` e raggiungibile dal gateway sulla rete Docker `tascabile-net`. |
| Credenziali, cookie e log | Token Bearer di 256 bit con confronto a tempo costante. I cookie della fonte restano in memoria nel gateway. I log registrano evento, ID della fonte, status, durata ed esito: nessun URL completo, cookie o token. Caddy rimuove `Cookie` in ingresso e `Set-Cookie` in uscita. |
| Risposte non valide | Limite di 4 MiB, solo tipi testuali, decodifica del charset. Verifiche, redirect non consentiti e corpi binari sono errori. |
| Consumo di risorse | Limiti di concorrenza e code finite, un solo Chromium alla volta, cooldown dopo un rinnovo fallito, limiti di Compose (256 MB, 1 CPU, `read_only`, `cap_drop: ALL`, `no-new-privileges`). |
| Gateway spento | Senza origine e token salvati, o con il toggle spento, la fonte non contatta il gateway. |

## Installazione

Usa Docker Engine rootful **28 o successivo**, Compose con `up --wait`, OpenSSL e Caddy. Con Docker Engine precedente a 28, host sullo stesso segmento L2 potevano raggiungere porte pubblicate su localhost. Verifica i binding dopo l’avvio. [Pubblicazione delle porte Docker](https://docs.docker.com/engine/network/port-publishing/)

Da una copia del repository sul server, prepara la cartella e il token.

```bash
docker version --format '{{.Server.Version}}'
docker compose version
ss -lnt '( sport = :8787 )'

install -d -m 0700 "$HOME/tascabile-network-gateway"
cp server/network-gateway/{*.ts,smoke-batcave.mjs,Dockerfile,compose.yaml,.dockerignore,.env.example,Caddyfile.example,Caddyfile.ddns.example} \
  "$HOME/tascabile-network-gateway/"
cd "$HOME/tascabile-network-gateway"
test -e .env || install -m 0600 .env.example .env

if ! sudo test -e .env.gateway-token; then
  (
    set -o pipefail
    openssl rand -hex 32 | sudo sh -c 'umask 077; cat > .env.gateway-token.new' &&
      sudo chown root:1000 .env.gateway-token.new &&
      sudo chmod 0440 .env.gateway-token.new &&
      sudo mv -T .env.gateway-token.new .env.gateway-token
  )
fi
```

`root:1000` consente all’utente `node` dell’immagine di leggere il secret nella configurazione rootful. Con rootless o user namespace remapping verifica la mappatura di UID e GID. [Secret Compose](https://docs.docker.com/compose/how-tos/use-secrets/)

### Rete condivisa con FlareSolverr

Il gateway raggiunge FlareSolverr per nome sulla rete esterna `tascabile-net`. Creala una volta:

```bash
docker network create tascabile-net
```

Nel `compose.yaml` del FlareSolverr già installato aggiungi soltanto la rete, senza altre modifiche. La porta resta pubblicata solo sul loopback (`127.0.0.1:8191:8191`) e il nome del servizio deve essere `flaresolverr`, oppure adatta l’URL.

```yaml
services:
  flaresolverr:
    # ... configurazione esistente invariata ...
    networks:
      - default
      - tascabile-net

networks:
  tascabile-net:
    external: true
```

Poi `docker compose up -d` nella cartella di FlareSolverr e, per verificare il collegamento dal container del gateway dopo il suo avvio:

```bash
docker compose exec gateway node -e "fetch('http://flaresolverr:8191/health').then(r => console.log(r.status))"
```

### Variabili

| Variabile | Impostazione |
| --- | --- |
| `GATEWAY_SOURCES` | Fonti del registro servite da `/v1/sources`, separate da virgola: `batcave`. Vuoto di default. |
| `GATEWAY_FLARESOLVERR_URL` | `http://flaresolverr:8191/v1`. Vuoto di default: senza solver una verifica risponde `HUMAN_VERIFICATION_REQUIRED` e Paperback mostra il banner. |
| `GATEWAY_FETCH_TIMEOUT_MS` | Budget di una richiesta normale verso la fonte, da 1000 a 30000 ms. Default 10000. |
| `GATEWAY_CATALOG_URL` | URL HTTPS autorizzato del catalogo Juin Jutsu con `{page}` come ultimo segmento. Vuoto di default. |
| `GATEWAY_TIMEOUT_MS` | Budget del catalogo da 250 a 10000 ms. Default 3000. |
| `GATEWAY_PUBLISHED_PORT` | Porta host sul loopback. Default 8787. Se la cambi, aggiorna anche l’upstream Caddy e i controlli. |
| `GATEWAY_IMAGE`, `NODE_IMAGE` | Tag locale e immagine base. Default `node:24-trixie-slim`, necessario per il curl delle fonti. Per build riproducibili puoi fissare il digest, per esempio `NODE_IMAGE=node:24-trixie-slim@sha256:4d00acb4bcc42c454c4eb801526f7ad7f772ea3bd4fd168c5cc2e384abcbb9d4`; il pin non è obbligatorio e va aggiornato quando Debian aggiorna curl o OpenSSL. |
| `GATEWAY_HOST`, `GATEWAY_PORT` | Ascolto Node: in Compose `0.0.0.0:8787` dentro il container, in esecuzione diretta `127.0.0.1:8787`. |
| `GATEWAY_TOKEN_FILE`, `GATEWAY_TOKEN` | File del token o valore per avvio diretto, mutuamente esclusivi. Compose monta `.env.gateway-token`. |

```bash
docker compose config --quiet
docker compose up -d --build --wait
docker ps --filter "id=$(docker compose ps -q gateway)" --format '{{.Names}} {{.Ports}}'
curl --fail --silent --show-error http://127.0.0.1:8787/healthz
docker compose logs --tail 100 gateway
```

La porta pubblicata deve apparire come `127.0.0.1:8787->8787/tcp`. Se compare `0.0.0.0` o `[::]` come binding host, correggi il mapping prima di configurare l’ingresso. Le porte pubblicate da Docker possono seguire regole diverse da quelle di `ufw`. [Docker e firewall](https://docs.docker.com/engine/network/packet-filtering-firewalls/)

### Caddy

- Su **HTTPS 443** con un nome dedicato, usa [Caddyfile.example](../server/network-gateway/Caddyfile.example).
- Con **un solo hostname DDNS e una porta dedicata**, usa [Caddyfile.ddns.example](../server/network-gateway/Caddyfile.ddns.example) e sostituisci `example.ddns.net:8445`. In Paperback inserisci `https://example.ddns.net:8445` con il tuo nome. Per l’accesso da Internet consenti la porta nel firewall dell’host (`sudo ufw allow 8445/tcp` con ufw) e inoltrala sul router verso l’host di Caddy. I meccanismi ACME hanno i propri prerequisiti di validazione del nome: il solo inoltro di `8445` non li soddisfa. [Indirizzi Caddyfile](https://caddyserver.com/docs/caddyfile/concepts#addresses), [HTTPS automatico](https://caddyserver.com/docs/automatic-https)

Entrambi gli esempi ammettono solo `/healthz`, `/v1/status`, `/v1/juinjutsu/catalog` e `/v1/sources/*`, non hanno la direttiva `log` (access log spento), rimuovono `Cookie` verso il gateway e `Set-Cookie` verso il client, e aspettano fino a 120 s la risposta perché un rinnovo può durare 75 s. `/v1/metrics` resta consultabile solo dall’host.

Caddy deve raggiungere il loopback dell’host: installalo sull’host oppure in un container con `network_mode: host`. Su una rete bridge `127.0.0.1` sarebbe il loopback del container. Un esempio di servizio Caddy in container:

```yaml
services:
  caddy:
    image: caddy:2
    network_mode: host
    restart: unless-stopped
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
      - caddy_config:/config

volumes:
  caddy_data:
  caddy_config:
```

Prima di modificare il Caddyfile effettivo, salvane una copia. Integra solo il blocco di esempio e valida:

```bash
# Caddy sull’host come servizio systemd
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl reload caddy

# Caddy in un container con rete host
caddy_container=nome-container-caddy
docker exec "$caddy_container" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
docker exec "$caddy_container" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
```

Verifica l’URL HTTPS dal Wi-Fi di casa e da rete mobile. Se il router non supporta il NAT loopback, il nome pubblico può risultare irraggiungibile dalla LAN; un DNS locale che risolve lo stesso nome verso Caddy consente l’accesso con lo stesso certificato.

```bash
gateway_origin=https://example.ddns.net:8445
curl --fail --silent --show-error "$gateway_origin/healthz"
{ printf 'Authorization: Bearer '; sudo cat .env.gateway-token; } |
  curl --fail --silent --show-error --header @- "$gateway_origin/v1/status"
```

Per la prova reale di BatCave usa lo [script di smoke test](NETWORK_GATEWAY_TESTING.md#integrazione-reale-batcave) sul server.

### Paperback

In **BatCave** (o **Juin Jutsu Team**) → **Avanzate – Network Gateway (opzionale)** → **Configura connessione**, inserisci l’origine HTTPS con eventuale porta e il token esadecimale. Salva, usa **Verifica connessione** e attiva il toggle. Per BatCave lo stato atteso è *Gateway raggiungibile, fonte abilitata*; *senza servizio di verifica* indica `GATEWAY_FLARESOLVERR_URL` vuoto. Le impostazioni sono separate per fonte. **Ripristina impostazioni di rete** cancella origine e token e torna alla modalità nativa.

### Aggiornamento, rollback e disattivazione

Prima di aggiornare, salva `.env`, il file secret, Compose, il Dockerfile e il Caddyfile in una directory privata. Conserva l’immagine in uso con `docker image tag "$(docker compose images -q gateway)" tascabile-network-gateway:backup`. Per aggiornare, preserva configurazione e token, costruisci una nuova immagine (`docker compose up -d --build --wait`, con `docker compose build --pull` per prendere gli aggiornamenti Debian di curl e OpenSSL) e ripeti gli smoke test. Per tornare indietro, ripristina la configurazione, imposta `GATEWAY_IMAGE=tascabile-network-gateway:backup` e usa `docker compose up -d --no-build --force-recreate --wait`.

Per disattivare solo BatCave sul server svuota `GATEWAY_SOURCES` o `GATEWAY_FLARESOLVERR_URL` e ricrea il container: Paperback torna al banner nativo. Per disattivare il servizio, torna in modalità nativa sul dispositivo, rimuovi il blocco gateway dal Caddyfile, valida e ricarica Caddy, chiudi le regole di firewall e di inoltro dedicate e usa `docker compose down` dalla cartella del gateway.

## Test e cronologia

La [guida di verifica](NETWORK_GATEWAY_TESTING.md) include i test automatici, lo script di integrazione reale e la matrice iPhone.

- **BatCave 1.4.12.10** carica pagine e API di `batcave.biz` tramite `/v1/sources/batcave/fetch` quando il gateway è configurato, con ritorno automatico al percorso nativo e al banner.
- **Juin Jutsu 1.1.1** mostra il gateway tra le impostazioni avanzate e chiarisce il supporto delle porte HTTPS dedicate nel messaggio di validazione.
- **Juin Jutsu 1.1.0** ha introdotto il gateway opzionale per catalogo e ricerca locale.

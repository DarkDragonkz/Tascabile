# Tascabile Network Gateway

Il gateway è opzionale e spento per impostazione predefinita. L’unica operazione disponibile riguarda il catalogo e la ricerca locale di **Juin Jutsu Team**. Al momento il progetto non dispone di un upstream autorizzato. Mantieni Paperback in modalità nativa finché un gestore concede accesso automatico a un endpoint compatibile con FoOlSlide.

Il gateway non usa servizi di risoluzione delle challenge e lascia le verifiche a Paperback. Quando il percorso nativo di una fonte implementa il banner e il sito chiede una verifica, Paperback gestisce la procedura interattiva.

```mermaid
flowchart LR
    A[Paperback 0.9] --> J[Juin Jutsu Team]
    J -->|Modalità nativa o errore gateway| N[Rete nativa Paperback]
    J -->|Solo catalogo e ricerca locale| C[Client gateway]
    C -->|HTTPS e token Bearer| P[Caddy o ingresso VPN HTTPS]
    P -->|Loopback host| G[Network Gateway]
    G -->|HTTPS, host fisso e IP verificato| U[Catalogo FoOlSlide autorizzato]
    J -->|Home aggiornamenti, scheda, capitoli, immagini| N
```

Il backend usa TypeScript e i moduli HTTP, TLS, DNS e crypto di Node 24, riutilizzando la toolchain del progetto. In caso di errore, il client scarta le pagine parziali e riparte dalla prima pagina nativa. Le richieste concorrenti di catalogo e ricerca condividono il caricamento. La cache locale dura cinque minuti. Il client aspetta fino a 5 secondi a richiesta e 10 secondi per il catalogo, con una pausa di 30 secondi dopo un errore. Il runtime Paperback non espone la cancellazione del trasporto. Il client lascia terminare la richiesta già inoltrata prima di avviarne un’altra via gateway.

Quando ci sarà una seconda fonte autorizzata, i punti di estensione saranno la registrazione dell’operazione e della destinazione in `server.ts` e `config.ts`, la validazione del payload accanto a `catalog.ts` e l’adattatore della fonte in Paperback. `https-provider.ts` contiene i controlli di trasporto da riusare. `src/common/networkGateway*.ts` contiene client e impostazioni condivisibili. Una nuova operazione richiede fixture, test del provider e fallback nativo.

## Contratto HTTP

| Operazione | Autenticazione | Risposta `200` |
| --- | --- | --- |
| `GET /healthz`, `HEAD /healthz` | Pubblica | `GET` restituisce `{"ok":true}`. `HEAD` restituisce solo gli header. |
| `GET /v1/status` | Bearer | `{"ok":true,"catalogEnabled":true}` oppure `catalogEnabled:false`. Descrive il servizio e la configurazione. |
| `GET /v1/juinjutsu/catalog?page=1` | Bearer | `{"comics":[...]}`. Le pagine vanno da `1` a `20`, con al massimo 30 record e una pagina `{"comics":[]}` per terminare. |
| `GET /v1/metrics` | Bearer | Oggetto JSON con `requests`, `failures`, `attempts`, `cacheHits`, `coalesced` e `inFlight`. Nell’esempio Caddy è accessibile dall’host. |

I record catalogo includono `id` intero positivo, `name`, `stub` e campi facoltativi `author`, `artist`, `description`, `adult`, `created`, `thumb_url`, `fullsized_thumb_url`. Gli stub devono corrispondere agli ID del reader nativo. Le copertine accettate usano il dominio e il percorso del reader Juin Jutsu. I pannelli rimangono a carico della rete nativa di Paperback.

| Status | Valori possibili di `error` nell’oggetto JSON |
| --- | --- |
| `400`, `401`, `404` | `INVALID_REQUEST`, `UNAUTHORIZED`, `NOT_FOUND` |
| `403` | `ACCESS_DENIED`, `HUMAN_VERIFICATION_REQUIRED` |
| `429` | `RATE_LIMITED` |
| `500` | `INTERNAL_ERROR` |
| `502` | `UPSTREAM_INVALID`, `UPSTREAM_REDIRECT`, `UPSTREAM_UNAVAILABLE` |
| `503` | `BUSY`, `CATALOG_DISABLED`, `UPSTREAM_RATE_LIMITED` |
| `504` | `UPSTREAM_TIMEOUT` |

## Sicurezza

| Rischio | Controllo |
| --- | --- |
| Proxy aperto, SSRF, DNS rebinding | Il client invia soltanto un numero di pagina. Il provider usa hostname e percorso prefissati, risolve A e AAAA, rifiuta IP privati e speciali, connette all’IP verificato e valida il certificato per il nome configurato. I redirect sono errori. Il provider legge una risposta e non esegue sottorichieste browser. La rete Docker consente egress. Isolamento, DNS e routing vanno verificati sul server. |
| Credenziali e log | Token Bearer di 256 bit, autenticazione a confronto costante e file secret in Compose. Il gateway scarta header e cookie dell’upstream e registra solo esiti e contatori. Paperback conserva origine e token in una singola voce di stato sicuro per fonte. Cifratura e persistenza su iOS restano da provare. |
| Risposte non valide | Limite upstream di 256 KiB e validazione di status, MIME, codifica e schema FoOlSlide. Challenge, accesso negato, risposte HTML non utilizzabili e redirect sono errori fuori dalla cache. |
| Consumo risorse e traffico ostile | Fino a 64 connessioni in ingresso, header di 8 KiB, GET senza body, 4 richieste upstream simultanee e coalescing per pagina. Rate limit separati per richieste autentiche e prive di credenziali valide. Cache in memoria di 20 pagine per 30 secondi. Un retry per i guasti transitori idonei entro il timeout. Compose limita CPU, memoria, processi e log. |

## Installazione dopo l’autorizzazione dell’upstream

Usa Docker Engine rootful **28 o successivo**, Compose con `up --wait`, OpenSSL e Caddy. Con Docker Engine precedente a 28, host sullo stesso segmento L2 potevano raggiungere porte pubblicate su localhost. Usa una porta libera sul loopback per il gateway e verifica i binding dopo l’avvio. [Pubblicazione delle porte Docker](https://docs.docker.com/engine/network/port-publishing/)

Da una copia del repository sul server, prepara la cartella e il token.

```bash
docker version --format '{{.Server.Version}}'
docker compose version
ss -lnt '( sport = :8787 )'

install -d -m 0700 "$HOME/tascabile-network-gateway"
cp server/network-gateway/{*.ts,Dockerfile,compose.yaml,.dockerignore,.env.example,Caddyfile.example,Caddyfile.ddns.example} \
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

| Variabile | Impostazione |
| --- | --- |
| `GATEWAY_CATALOG_URL` | URL HTTPS autorizzato con `{page}` come ultimo segmento, per esempio `https://catalog.example.com/fooslide/comics/{page}`. Vuoto di default. |
| `GATEWAY_TIMEOUT_MS` | Budget upstream da 250 a 10000 ms. Default 3000. |
| `GATEWAY_PUBLISHED_PORT` | Porta host sul loopback. Default 8787. Se la cambi, aggiorna anche l’upstream Caddy e i controlli. |
| `GATEWAY_IMAGE`, `NODE_IMAGE` | Tag locale del servizio e immagine base. Per build riproducibili, fissa la base con `NODE_IMAGE=node:24-bookworm-slim@sha256:<digest>` usando il digest verificato per la release. |
| `GATEWAY_HOST`, `GATEWAY_PORT` | Ascolto Node. In Compose `0.0.0.0:8787` dentro il container. In esecuzione diretta il default è `127.0.0.1:8787`. |
| `GATEWAY_TOKEN_FILE`, `GATEWAY_TOKEN` | File del token o valore per avvio diretto, mutuamente esclusivi. Compose monta `.env.gateway-token`. |

```bash
docker compose config --quiet
docker compose up -d --build --wait
docker ps --filter "id=$(docker compose ps -q gateway)" --format '{{.Names}} {{.Ports}}'
curl --fail --silent --show-error http://127.0.0.1:8787/healthz
docker compose logs --tail 100 gateway
```

La porta pubblicata deve apparire come `127.0.0.1:8787->8787/tcp`. Se compare `0.0.0.0` o `[::]` come binding host, correggi il mapping prima di configurare l’ingresso. Le porte pubblicate da Docker possono seguire regole diverse da quelle di `ufw`. [Docker e firewall](https://docs.docker.com/engine/network/packet-filtering-firewalls/)

### Caddy con hostname dedicato o con DDNS e porta dedicata

- Su **HTTPS 443**, usa [Caddyfile.example](../server/network-gateway/Caddyfile.example) e sostituisci il nome DNS. Con VPN, limita il matcher `remote_ip` ai CIDR effettivi oppure applica il limite all’ingresso della VPN. Il dispositivo deve fidarsi del certificato.
- Con **un solo hostname DDNS**, usa [Caddyfile.ddns.example](../server/network-gateway/Caddyfile.ddns.example) e sostituisci `example.ddns.net`. La porta HTTPS di esempio è `8445`. In Paperback inserisci `https://example.ddns.net:8445` con il tuo nome DNS. Per accesso da Internet, consenti `8445/tcp` nel firewall dell’host, per esempio `sudo ufw allow 8445/tcp` se usi ufw, e inoltra la stessa porta sul router verso l’host Caddy. I meccanismi ACME richiedono i propri prerequisiti di validazione del nome. Il solo inoltro di `8445` non li soddisfa. [Indirizzi Caddyfile](https://caddyserver.com/docs/caddyfile/concepts#addresses), [HTTPS automatico](https://caddyserver.com/docs/automatic-https)

Con Caddy **sull’host** o **in un container Linux con `network_mode: host`**, il proxy raggiunge il loopback host. In un container su rete bridge, `127.0.0.1` è il loopback del container stesso. Prima di modificare il file, salvalo nella directory di backup. Integra il solo blocco di esempio nel Caddyfile effettivo e usa la coppia di comandi per il tuo caso. [Rete host Docker](https://docs.docker.com/engine/network/drivers/host/)

```bash
# Caddy installato sull’host come servizio systemd
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl reload caddy

# Caddy in un container su rete host
caddy_container=nome-container-caddy
docker exec "$caddy_container" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
docker exec "$caddy_container" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
```

Entrambi gli esempi ammettono health, status e catalogo. Mantieni gli access log senza credenziali e consulta `/v1/metrics` dall’host. Verifica l’URL HTTPS dal Wi-Fi di casa e da rete mobile. Se il router non supporta il NAT loopback, il nome pubblico può risultare irraggiungibile dalla LAN. Un DNS locale che risolve lo stesso hostname verso Caddy può consentire l’accesso con lo stesso certificato. Quando il gateway è irraggiungibile, Paperback torna al percorso nativo.

```bash
gateway_origin=https://example.ddns.net:8445
curl --fail --silent --show-error "$gateway_origin/healthz"
for gateway_path in /v1/status '/v1/juinjutsu/catalog?page=1'; do
  { printf 'Authorization: Bearer '; sudo cat .env.gateway-token; } |
    curl --fail --silent --show-error --header @- "$gateway_origin$gateway_path"
done
```

### Paperback e rollback

In **Juin Jutsu Team → Avanzate – Network Gateway (opzionale) → Configura connessione**, inserisci l’origine HTTPS con eventuale porta e il token esadecimale. Salva, poi usa **Verifica connessione**. Lo stato verifica autenticazione e configurazione. La prova del catalogo verifica anche l’upstream. Attiva il toggle dopo entrambe le verifiche. **Ripristina impostazioni di rete** cancella la configurazione gateway.

Prima di aggiornare, salva `.env`, il file secret, Compose, il Dockerfile e il Caddyfile in una directory privata. Conserva l’immagine in uso con `docker image tag "$(docker compose images -q gateway)" tascabile-network-gateway:backup`. Per aggiornare, preserva configurazione e token, costruisci una nuova immagine e ripeti gli smoke test. Per tornare alla versione precedente, ripristina la configurazione, imposta `GATEWAY_IMAGE=tascabile-network-gateway:backup` e usa `docker compose up -d --no-build --force-recreate --wait`. Conserva i backup e i token con permessi restrittivi.

Per disattivare il servizio, torna in modalità Nativa sul dispositivo, rimuovi il solo blocco gateway dal Caddyfile, valida e ricarica Caddy. Chiudi le eventuali regole di firewall e di inoltro porte dedicate. `docker compose down` ferma il gateway dalla directory di installazione.

## Test e cronologia

La [guida di verifica](NETWORK_GATEWAY_TESTING.md) include i test automatici, la matrice iPhone e i limiti delle prove locali.

- **Juin Jutsu 1.1.1** mostra il gateway tra le impostazioni avanzate e chiarisce il supporto delle porte HTTPS dedicate nel messaggio di validazione.
- **Juin Jutsu 1.1.0** ha introdotto il gateway opzionale per catalogo e ricerca locale.

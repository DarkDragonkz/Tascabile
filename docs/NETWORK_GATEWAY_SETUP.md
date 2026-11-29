# Installazione del Tascabile Network Gateway

Questa procedura usa Docker Engine rootful 28 o successivo, il plugin `docker compose` con supporto per `up --wait`, OpenSSL e Caddy già installato direttamente sull’host Ubuntu. Il gateway ha una propria rete bridge e pubblica la porta soltanto su `127.0.0.1`. Caddy termina HTTPS e il gateway autentica le operazioni con token Bearer. Con Docker Engine precedente alla versione 28, la pubblicazione su localhost poteva essere raggiungibile da host sullo stesso segmento L2. [Pubblicazione delle porte in Docker](https://docs.docker.com/engine/network/port-publishing/)

## Preparazione su Ubuntu

Da una copia dei file di questa versione, avvia i seguenti comandi dalla radice del repository. I percorsi e i domini di esempio sono segnaposto per la tua installazione.

```bash
docker version --format '{{.Server.Version}}'
docker compose version
caddy version
ss -lnt '( sport = :8787 )'

install -d -m 0700 "$HOME/tascabile-network-gateway"
cp server/network-gateway/{*.ts,Dockerfile,compose.yaml,.dockerignore,.env.example,Caddyfile.example,README.md} \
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

Se la porta `8787` è occupata, imposta `GATEWAY_PUBLISHED_PORT` in `.env` a una porta libera e usa quella porta nei controlli sull’host e nel blocco Caddy. La porta interna del container resta `8787`. Il file del token è un secret Compose montato in sola lettura. La modalità `0440` concede accesso nel container al gruppo `1000` dell’utente `node` dell’immagine ufficiale. Per rootless Docker o user namespace remapping, verifica la mappatura dell’UID e del GID prima di applicare questi permessi. [Secret in Compose](https://docs.docker.com/compose/how-tos/use-secrets/), [Immagini Docker ufficiali Node.js](https://github.com/nodejs/docker-node/blob/main/docs/BestPractices.md)

In `.env`, lascia `GATEWAY_CATALOG_URL` vuoto per provare il solo servizio. Usa un URL HTTPS completo con `{page}` come ultimo segmento soltanto dopo aver confermato che l’endpoint è autorizzato per le richieste server-to-server e che gli ID e le copertine coincidono con il catalogo nativo. Il catalogo è l’unica operazione instradata al gateway. L’endpoint deve restituire pagine FoOlSlide compatibili, al massimo 30 elementi per pagina e `{"comics":[]}` entro la pagina 20. Gli URL di esempio utilizzano domini riservati alla documentazione.

```dotenv
GATEWAY_CATALOG_URL=https://catalog.example.com/fooslide/comics/{page}
```

```bash
docker compose config --quiet
docker compose up -d --build --wait
docker compose ps
curl --fail --silent --show-error http://127.0.0.1:8787/healthz
docker compose logs --tail 100 gateway
```

`127.0.0.1` nel container appartiene al container stesso. Il servizio ascolta su `0.0.0.0:8787` dentro il container e Docker collega la porta al loopback dell’host. Caddy, installato sull’host, contatta quella porta pubblicata. Se Caddy gira in un container, serve una rete privata condivisa e il nome del servizio come upstream. Il file Compose di esempio adotta Caddy sull’host.

FlareSolverr ha un ciclo operativo indipendente. Se vuoi inventariare l’istanza esistente senza avviare richieste upstream, esegui questi comandi sul server. Il tag `latest` descrive il riferimento usato all’installazione. I log di avvio e i digest identificano l’istanza in esecuzione. [FlareSolverr](https://github.com/FlareSolverr/FlareSolverr)

```bash
docker inspect --format '{{.Config.Image}} {{.Image}}' flaresolverr
docker image inspect --format '{{json .RepoDigests}}' "$(docker inspect --format '{{.Image}}' flaresolverr)"
docker logs flaresolverr 2>&1 | awk '/FlareSolverr [0-9]+\./ { version = $0 } END { if (version) print version }'
```

## Caddy, HTTPS e accesso via VPN

Per accesso privato, usa un nome DNS raggiungibile tramite la VPN e un certificato valido sul dispositivo. Se il server riceve direttamente le connessioni VPN, aggiungi al matcher `@gateway` una riga Caddy `remote_ip` con i CIDR della VPN e instrada il nome verso l’indirizzo VPN. Verifica l’accesso sia con VPN connessa sia da fuori VPN. Se Caddy si trova dietro un altro proxy, `remote_ip` vede il peer TCP. In questo caso applica il limite sulla VPN o sul proxy che riceve direttamente i client. Per certificati su nomi interni servono una configurazione DNS/TLS compatibile con la VPN o una CA già fidata dal dispositivo. [Matcher `remote_ip`](https://caddyserver.com/docs/caddyfile/matchers#remote-ip), [HTTPS automatico in Caddy](https://caddyserver.com/docs/automatic-https)

Se serve accesso pubblico, configura il DNS del sottodominio e usa il blocco in `Caddyfile.example` con il nome reale. Caddy gestisce HTTPS e rinnovo del certificato se sono soddisfatti i requisiti di emissione. La porta `8191` resta su loopback come nell’installazione esistente. Per il gateway usa `443` tramite Caddy e lascia l’access log di questo sito disattivato, o applica la redazione di credenziali e query nella configurazione dei log. [Reverse proxy Caddy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy), [Log Caddy](https://caddyserver.com/docs/caddyfile/directives/log)

Salva il Caddyfile esistente, poi aggiungi soltanto il blocco del gateway. Se l’infrastruttura usa un file importato o un altro percorso di configurazione, applica il blocco e la validazione alla configurazione effettiva del servizio.

```bash
install -d -m 0700 "$HOME/.local/state/tascabile-network-gateway"
sudo cp -a /etc/caddy/Caddyfile "$HOME/.local/state/tascabile-network-gateway/Caddyfile.before-gateway"
sudoedit /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl reload caddy
```

Controlla HTTPS, stato autenticato e, dopo aver configurato un upstream autorizzato, una singola pagina del catalogo. `curl --header @-` legge l’autorizzazione dallo stdin e tiene il valore fuori dagli argomenti del processo. Esegui da un terminale senza tracciamento della shell e usa il nome DNS configurato.

```bash
gateway_origin=https://gateway.example.com
curl --fail-with-body --silent --show-error "$gateway_origin/healthz"
{
  printf 'Authorization: Bearer '
  sudo cat .env.gateway-token
} | curl --fail-with-body --silent --show-error --header @- "$gateway_origin/v1/status"
{
  printf 'Authorization: Bearer '
  sudo cat .env.gateway-token
} | curl --fail --silent --show-error --header @- --output /dev/null \
  --write-out '%{http_code}\n' "$gateway_origin/v1/juinjutsu/catalog?page=1"
```

`GET /v1/metrics` è autenticato e l’esempio Caddy lo lascia accessibile dall’host via loopback. La health check verifica la raggiungibilità del processo. Lo stato autenticato indica se il catalogo è abilitato nella configurazione, mentre la richiesta catalogo verifica anche la risposta dell’upstream.

```bash
{
  printf 'Authorization: Bearer '
  sudo cat .env.gateway-token
} | curl --fail-with-body --silent --show-error --header @- http://127.0.0.1:8787/v1/metrics
```

## Impostazioni Paperback

1. Apri le impostazioni di **Juin Jutsu Team**, quindi **Tascabile Network Gateway**.
2. Apri **Configura connessione** e imposta **Indirizzo HTTPS** con l’origine del gateway, per esempio `https://gateway.example.com`.
3. Inserisci il valore esadecimale in **Token di accesso** e salva. Se cambi l’origine, inserisci il relativo token durante lo stesso salvataggio. Con la stessa origine, il campo vuoto conserva il token esistente. La cifratura dello storage Paperback non è stata verificata.
4. Seleziona **Verifica connessione** e leggi **Stato del servizio**. La verifica è disponibile anche in modalità Nativa. Il messaggio «Gateway raggiungibile, catalogo configurato» conferma la raggiungibilità, l’autenticazione e l’attivazione della configurazione del catalogo. La richiesta catalogo dello smoke test verifica anche l’upstream.
5. Usa **Abilita Network Gateway** per passare alla modalità Gateway e provare il catalogo e la ricerca locale. **Svuota cache locale** permette di ripetere la prova con cache fredda.
6. Disattiva **Abilita Network Gateway** per tornare alla modalità Nativa. **Ripristina impostazioni di rete** rimuove anche la configurazione del gateway.

Consulta il [protocollo di prova iPhone](NETWORK_GATEWAY_TESTING.md) per verificare persistenza delle impostazioni e comportamento sul Wi-Fi e sulla rete mobile.

## Variabili d’ambiente

| Variabile | Valore e funzione |
| --- | --- |
| `GATEWAY_TOKEN_FILE` | Percorso del file contenente il token esadecimale di 64 caratteri. Compose lo monta da `.env.gateway-token`. |
| `GATEWAY_TOKEN` | Alternativa a `GATEWAY_TOKEN_FILE` per esecuzione diretta. Imposta un solo metodo. |
| `GATEWAY_CATALOG_URL` | Modello HTTPS autorizzato per il catalogo. Vuoto di default. |
| `GATEWAY_TIMEOUT_MS` | Tempo massimo complessivo per una richiesta upstream, da `250` a `10000`. Default `3000`. |
| `GATEWAY_HOST` | Indirizzo di ascolto del processo. Default `127.0.0.1`, `0.0.0.0` nel container. |
| `GATEWAY_PORT` | Porta di ascolto. Default e porta interna Compose `8787`. |
| `GATEWAY_PUBLISHED_PORT` | Porta sul loopback dell’host, opzione Compose con default `8787`. |
| `GATEWAY_IMAGE` | Tag dell’immagine del servizio in Compose. Default `tascabile-network-gateway:local`. |
| `NODE_IMAGE` | Base Docker per la build. Default `node:24-bookworm-slim`. Usa una base identificata da digest per riprodurre una build già validata. |

## Backup, aggiornamento e rollback

I backup contengono il token. Conservali in una directory privata con permessi restrittivi, usando un archivio cifrato se li trasferisci su un altro sistema. Da `~/tascabile-network-gateway`, salva la configurazione e assegna un tag all’immagine in esecuzione prima di aggiornare.

```bash
backup_dir="$HOME/.local/state/tascabile-network-gateway"
install -d -m 0700 "$backup_dir"
release_id="$(date -u +%Y%m%dT%H%M%SZ)"
docker image tag "$(docker compose images -q gateway)" "tascabile-network-gateway:backup-$release_id"
sudo tar -czf "$backup_dir/config-$release_id.tar.gz" .env .env.gateway-token Dockerfile .dockerignore compose.yaml *.ts
sudo chmod 0600 "$backup_dir/config-$release_id.tar.gz"
printf 'Backup: %s\n' "$release_id"
```

Per aggiornare, copia dalla nuova versione i file applicativi come nella preparazione iniziale e preserva `.env` e `.env.gateway-token`. Imposta `GATEWAY_IMAGE` in `.env` a un nuovo tag locale, quindi esegui `docker compose config --quiet`, `docker compose build --pull gateway` e `docker compose up -d --no-build --wait`. Ripeti i controlli di salute e lo smoke test autenticato. Il tag mobile dell’immagine base cambia nel tempo. Verifica e registra versione e digest dell’immagine prima di promuoverla.

```bash
docker compose exec -T gateway node --version
docker image inspect --format '{{.Id}}' "$(docker compose images -q gateway)"
```

Per ripristinare una versione, seleziona l’identificatore stampato dal backup. Il rollback a una versione precedente può ripristinare anche il suo token. Per un token revocato, imposta una credenziale nuova prima di riavviare.

```bash
cd "$HOME/tascabile-network-gateway"
backup_dir="$HOME/.local/state/tascabile-network-gateway"
release_id=INSERISCI_IDENTIFICATORE
sudo tar -xzf "$backup_dir/config-$release_id.tar.gz"
sed -i '/^GATEWAY_IMAGE=/d' .env
printf '\nGATEWAY_IMAGE=tascabile-network-gateway:backup-%s\n' "$release_id" >> .env
docker compose up -d --no-build --force-recreate --wait
curl --fail --silent --show-error http://127.0.0.1:8787/healthz
```

Per disinstallare, riporta Paperback in modalità Nativa, rimuovi il blocco del gateway dal Caddyfile e valida e ricarica Caddy. Il backup iniziale del Caddyfile serve per ripristinare quel blocco, preservando eventuali altri aggiornamenti intervenuti. Ferma e rimuovi il progetto Compose con `docker compose down`. Gestisci separatamente la rimozione dei file di installazione, token e backup secondo la tua politica di conservazione.

I file di esempio sono stati validati in locale con `docker compose config --quiet` (Compose 5.8.1) e `caddy adapt --adapter caddyfile --validate` (Caddy 2.11.9). La build dell’immagine, la pubblicazione effettiva sul server Ubuntu e il certificato del dominio reale devono essere verificati nella configurazione di destinazione.

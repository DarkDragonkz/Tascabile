# Test del Tascabile Network Gateway

## Suite automatica

Requisito Node.js 24. Dalla radice del repository, `npm run test` sincronizza le estensioni Comics, esegue i test esistenti e del gateway, verifica i tipi di estensioni e server e genera il bundle. Per il solo backend usa `npm run test:gateway`. Per il client nel runtime Node ufficiale usa `node --test --test-name-pattern="Juin Gateway" tests/runtime.test.mjs`.

| Verifica | Evidenza |
| --- | --- |
| ✅ Baseline | `npm run test` sul checkout `d5712ee`, 120 test passati, 13 fonti nel bundle. |
| ✅ Pipeline finale | `npm run test` ha superato 142 casi con zero errori o skip, TypeScript, lint, formato e bundle di 13 fonti. `npm run test:gateway` ha superato 10 casi. |
| ✅ Backend su rete locale controllata | Input e schema, health, autenticazione, registro disabilitato, DNS misto e indirizzi speciali, redirect, status, timeout, retry, limiti, risposte oltre soglia, cache, coalescing, riavvio e log. Il server Node riceve richieste HTTP reali. La suite sostituisce la connessione TLS upstream con un server HTTP locale e verifica le opzioni TLS e di pinning passate alla connessione. |
| ✅ Runtime Node Paperback | Modulo reale, stato sicuro, coalescing, cache, timeout simulato, verifica della guardia redirect come callback, fallback completo e isolamento del token rispetto al trasporto nativo. Il polyfill non invoca il gestore redirect nel trasporto. |
| ✅ Comics | Due sincronizzazioni complete hanno prodotto 11 file con percorsi e SHA-256 identici. |
| ✅ Configurazione locale | Compose 5.8.1 e Caddy 2.11.9 hanno validato gli esempi. Il processo Node 24 avviato con i file del container ha risposto `200` a health, `401` a status privo di token e `200` a status autenticato. |
| 🟡 Installazione reale | Docker Engine, Caddy in esecuzione, certificato, DNS, VPN e configurazione egress del server di destinazione richiedono uno smoke test. |
| 🟡 iPhone | Eseguire la matrice qui sotto. |
| 🔴 FlareSolverr | Provider e benchmark del solver fuori dall’implementazione. La versione installata sul server è da rilevare localmente con la procedura di inventario. |

La risposta HTML intermedia in `fixtures/network-gateway/intermediate.html` è sintetica e riproduce indicatori strutturali della pagina osservata nel test iniziale. Le prove usano solo credenziali di test e payload locali. [Test backend](../tests/network-gateway.test.mjs), [test Paperback](../tests/runtime.test.mjs), [fixture](../fixtures/network-gateway/intermediate.html).

## Benchmark locale

Misura del 29 novembre 2026, Node 24.11.1 su Windows. Catalogo sintetico di 30 elementi, 1.845 byte, origin HTTPS locale con certificato temporaneo e verifica TLS, ingresso al gateway via HTTP su loopback. Per isolare il costo del gateway, il benchmark indirizza il trasporto TLS alla fixture locale tramite il punto di iniezione del test. DNS reale, Caddy, VPN, rete mobile e provider pubblico sono fuori dal campione. CPU e RSS descrivono l’intero processo che ospita fixture, gateway e client. La RSS è osservata alla fine della riga e non indica la memoria incrementale del backend.

Per ripetere la misura, esegui `node server/network-gateway/benchmark.mjs` con Node 24 e OpenSSL nel `PATH`. Su Windows, se OpenSSL è disponibile soltanto con Git, imposta `TASCABILE_BENCH_OPENSSL` al percorso del suo eseguibile. Il benchmark genera il certificato e il token di prova in locale. [Script di benchmark](../server/network-gateway/benchmark.mjs).

| Scenario | N | Media ms | Mediana ms | P95 ms | Successi | Chiamate upstream | Byte ricevuti | CPU ms | RSS MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| HTTP diretto su TLS | 40 | 4,25 | 4,04 | 5,36 | 40 | 40 | 73.800 | 235 | 84,57 |
| Gateway, cache fredda | 40 | 6,44 | 6,10 | 8,26 | 40 | 40 | 73.800 | 265 | 88,46 |
| Gateway, cache calda | 40 | 2,26 | 2,28 | 3,03 | 40 | 0 | 73.800 | 141 | 93,03 |
| Diretto concorrente, 4 gruppi da 10 | 40 | 29,43 | 28,93 | 35,61 | 40 | 40 | 73.800 | 156 | 95,50 |
| Gateway concorrente, 4 gruppi da 10 sulla stessa pagina | 40 | 12,88 | 12,47 | 15,21 | 40 | 4 | 73.800 | 62 | 94,80 |
| Diretto, timeout | 5 | 253,83 | 251,12 | — | 0 | 5 | 0 | 0 | 94,44 |
| Gateway, timeout | 5 | 260,66 | 263,44 | — | 0 | 5 | 140 | 47 | 94,70 |
| Gateway irraggiungibile | 10 | 0,87 | 0,77 | — | 0 | 0 | 0 | 0 | 95,36 |

La cache calda ha richiesto quattro chiamate di preparazione fuori dal campione. Le prove di timeout hanno un budget di 250 ms e un upstream in ritardo di 650 ms. I 140 byte della riga timeout gateway sono le risposte JSON d’errore. Il tasso di successo e il numero di errori si ricavano da `successi / N` e `N − successi`. Il P95 è riportato per i campioni da 40. La cache fredda ha aggiunto circa 2,1 ms alla mediana locale. Dieci richieste concorrenti per pagina sono state servite con un accesso all’upstream per gruppo. I tempi BatCave forniti dal proprietario si riferiscono a un esperimento diverso.

## Protocollo Paperback su iPhone

Usa una build locale ottenuta con `npm run test` e servita con `npm run serve`. Su Wi-Fi, aggiungi in Paperback l’URL del repository mostrato dalla toolchain e installa Juin Jutsu `1.1.0`. Per le prove sulla rete mobile, installa la build prima di passare a quella rete. Usa un gateway di prova raggiungibile sul Wi-Fi e tramite VPN o HTTPS dalla rete mobile. Predisponi un catalogo di test autorizzato con gli stessi ID della fonte nativa e almeno due pagine. Per le risposte negative, usa un upstream di prova controllato.

| Prova | Risultato atteso | Evidenza da raccogliere |
| --- | --- | --- |
| Wi-Fi, prima installazione e modalità Nativa | Catalogo, ricerca e Home usano Paperback. Configurazione gateway opzionale. | Versioni app e fonte, ora, ID serie verificata e assenza di chiamate catalogo nei log gateway. |
| Wi-Fi, Configura connessione e salvataggio | Digitazione e incolla funzionano. Verifica connessione mostra «Gateway raggiungibile, catalogo configurato». Riaprire il modulo mostra il token come configurato. | Esito dello stato e verifica che l’interfaccia mascheri il campo. |
| Wi-Fi, Gateway attivo | Catalogo e ricerca trovano gli stessi ID del catalogo autorizzato. Si osservano `attempts` e chiamate `/catalog` con cache fredda. | Esito della ricerca, ID, contatori prima e dopo e tempo fino ai risultati. |
| Wi-Fi, Home, scheda, capitoli e reader | Ultime uscite, serie in corso, dettagli, elenco capitoli, copertina e prima/ultima pagina di un capitolo si caricano attraverso Paperback. | Due titoli, ID capitolo, numero e ordine pagine, eventuale errore HTTP senza header. |
| Svuota cache e richieste parallele | Il catalogo si ricarica. Home e ricerca concorrenti condividono il caricamento. La cache server può servire pagine già validate. | Esiti e differenza dei contatori. |
| Rete mobile, Gateway attivo | La verifica e il catalogo funzionano se DNS, TLS e VPN sono raggiungibili. | Tipo di rete, uso VPN, stato, tempo e contatori. |
| Rete mobile, gateway irraggiungibile | Catalogo completo via rete nativa dopo il budget gateway. Nessun catalogo parziale. | Tempo, messaggio di stato e numero di risultati. |
| Token appositamente errato | La verifica restituisce «Token rifiutato dal gateway». Home e ricerca continuano via nativo. | Messaggio e status `401`, con il token omesso. |
| Upstream di prova richiede verifica umana o nega accesso | Il gateway mostra la diagnosi corrispondente e Paperback avvia il catalogo nativo. Un banner è atteso solo sulle fonti che lo implementano, se il sito stesso richiede verifica. | Status `403` e codice gateway. Per il banner nativo usare una fonte con supporto già presente come Hasta Team, quando il sito chiede una verifica. |
| Ingresso di prova restituisce redirect | Il client scarta il redirect e riparte via nativo. La destinazione controllata non riceve richieste con l’autorizzazione. | Esito e contatori sul secondo host, con log di soli booleani relativi alla presenza dell’header. |
| Richiesta in volo, passaggio a Nativa | L’azione successiva usa il catalogo nativo. La risposta gateway precedente non ripopola la cache. | Ora del cambio, due ricerche e statistiche gateway. |
| Riavvio Paperback e cambio rete | Modalità e credenziale rimangono configurate. Verifica connessione riesce quando il gateway è raggiungibile. | Stato prima e dopo, nessuna copia del token. |
| Aggiornamento da Juin Jutsu `1.0.2` | Le serie già salvate conservano ID e posizione. Le vecchie preferenze, incluso il filtro adulti, persistono. Il gateway inizia disabilitato. | Serie prima e dopo, numero del capitolo e stato del filtro. |
| Ripristina impostazioni di rete | Token e origine rimossi, Nativa selezionata. Il filtro contenuti conserva la propria impostazione. | Stato finale e risultato della ricerca. |

Per ogni prova conserva ora e fuso orario, app/iOS, versione dell’estensione, modalità e rete, operazione, tempi, status e codice d’errore. In caso di problema associa qualche riga di log Paperback o gateway con token, cookie, URL privati e query personali rimossi. [Installazione e rollback](NETWORK_GATEWAY_SETUP.md).

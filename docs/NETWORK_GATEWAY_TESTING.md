# Verifica del Network Gateway

## Test automatici

Usa Node.js 24 dalla radice del repository.

```bash
npm run test
npm run test:gateway
node --test --test-name-pattern="Juin Gateway" tests/runtime.test.mjs
```

`npm run test` include sync Comics, suite completa, TypeScript, lint, formato e bundle delle 13 fonti. Per verificare la riproducibilità, esegui `npm run sync:comics` due volte e confronta percorsi e SHA-256 in `src/Batcave/`, `src/ReadComicsOnline/` e `src/utils/mmrcms/`.

Verifica di Juin Jutsu `1.1.1` su Windows con Node 24. La pipeline ha superato 145 test e incluso 13 fonti. Le due sincronizzazioni hanno prodotto 11 file Comics identici. I 10 test del backend e la validazione dei file di esempio con Compose 5.8.1 e Caddy 2.11.9 sono passati.

I test del backend fanno passare richieste HTTP reali su loopback e simulano l’upstream per autenticazione, validazione, errori, limiti, cache e sicurezza. La fixture HTML di verifica è sintetica. I test del client usano il runtime Node ufficiale e verificano salvataggio con porta, avvio senza configurazione, richieste a host nativi, separazione del token e fallback. Il polyfill espone la registrazione del gestore redirect, ma non lo invoca durante il trasporto. Il test richiama il selettore registrato per verificare che restituisca il redirect nativo. [Test backend](../tests/network-gateway.test.mjs), [test Paperback](../tests/runtime.test.mjs).

Per validare le configurazioni, esegui questi comandi da `server/network-gateway` con Compose e Caddy disponibili.

```bash
docker compose config --quiet
caddy adapt --config Caddyfile.example --adapter caddyfile --validate
caddy adapt --config Caddyfile.ddns.example --adapter caddyfile --validate
```

Il benchmark ripetibile usa un catalogo sintetico via TLS su loopback. Esegui `node server/network-gateway/benchmark.mjs` dalla radice con Node 24 e OpenSSL. Se OpenSSL è fuori dal `PATH`, imposta `TASCABILE_BENCH_OPENSSL` al percorso dell’eseguibile. L’output misura il processo locale, con certificato temporaneo e senza le variabili di una rete o di un’installazione reale. [Script benchmark](../server/network-gateway/benchmark.mjs)

## Prove iPhone

Genera il bundle con `npm run test`, poi usa `npm run serve` per aggiungere l’URL di prova a Paperback. Per passare alla rete mobile, installa prima la build. Le prove con gateway acceso richiedono un’infrastruttura di test e un upstream autorizzato.

| Prova | Risultato atteso |
| --- | --- |
| Prima installazione o upgrade a Juin Jutsu `1.1.1` | **Avanzate – Network Gateway (opzionale)** visibile e spenta su stato pulito. ID e preferenze pregresse conservati nell’upgrade, incluse eventuali impostazioni gateway già salvate. |
| Home, ricerca, scheda, capitoli e reader in Nativa | Operazioni e immagini caricate via Paperback. Nessuna richiesta di catalogo nei log gateway. |
| Inserimento `https://example.ddns.net/tascabile` | Salvataggio rifiutato con il messaggio che spiega la porta facoltativa e l’assenza di un percorso. Con un’origine valida, il token è mascherato durante l’inserimento. |
| BatCave, Read Comics Online, Hasta Team | Home e reader funzionano quando le fonti rispondono. Se il sito richiede verifica e il reader la supporta, Paperback mostra il banner nativo. |
| Gateway attivo da Wi-Fi e rete mobile | La diagnosi conferma HTTPS e autenticazione. Il catalogo autorizzato e la ricerca usano gli stessi ID nativi. Ultime uscite, scheda e reader usano la rete Paperback. |
| Gateway irraggiungibile, token errato o upstream che rifiuta l’accesso | Diagnosi corrispondente e catalogo completo tramite percorso nativo. |
| Redirect da un ingresso di prova controllato | Il client torna alla rete nativa. La destinazione del redirect non riceve il token. Con gateway spento, il redirect nativo continua a funzionare. |
| Riavvio, svuotamento cache e ripristino | Il riavvio conserva la configurazione. Lo svuotamento ricarica il catalogo. Il ripristino elimina origine e token e torna alla modalità Nativa. |

Per ogni prova registra versione dell’app e della fonte, ora, rete, modalità, operazione, esito ed eventuali codici HTTP. Condividi solo log privi di token, cookie e URL personali. Restano da verificare persistenza e trasporto iOS, build Docker su Linux, certificato e raggiungibilità della configurazione effettiva. [Installazione e rollback](NETWORK_GATEWAY.md)

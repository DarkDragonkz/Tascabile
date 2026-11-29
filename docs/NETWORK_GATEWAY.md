# Tascabile Network Gateway

Il gateway è un servizio opzionale per il catalogo e la ricerca locale di **Juin Jutsu Team**. Usa un endpoint FoOlSlide compatibile configurato dall’operatore dopo aver ottenuto l’autorizzazione del gestore. La modalità nativa è il valore iniziale e il servizio parte con il catalogo disabilitato. Le 13 fonti attive sono incluse nel bundle.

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

Il backend usa TypeScript e i moduli HTTP, TLS, DNS e crypto di Node 24. L’esecuzione nativa dei file `.ts` con sintassi erasable evita una fase di build per il container. Python avrebbe consentito lo stesso disegno, con un secondo ambiente di sviluppo e un secondo percorso per tipizzazione e test. Node riusa la toolchain della repository e permette di eseguire insieme i test del servizio e le regressioni del runtime Paperback.

Il client usa solo API Paperback. Condivide un caricamento del catalogo tra Home e ricerca e conserva le pagine validate come un unico catalogo per cinque minuti. In caso di errore riparte dalla prima pagina nativa. La diagnostica distingue servizio irraggiungibile, errore di autenticazione, limiti, verifica richiesta, accesso negato e risposte non valide. Una pausa di 30 secondi evita tentativi ripetuti lato app. Una richiesta al gateway può aggiungere al massimo 5 secondi di attesa, con un budget complessivo di 10 secondi per il catalogo. L’API Paperback non espone cancellazione per la singola richiesta. Il client avvia al massimo una richiesta di gateway alla volta anche dopo la scadenza del proprio timer.

Il server ha quattro slot upstream e coalesca le richieste per pagina. Memorizza fino a 20 pagine per 30 secondi. Un guasto transitorio idoneo può produrre un solo retry dopo 120 ms nel budget totale. Verifiche, rifiuti e redirect chiudono il tentativo corrente con un errore esplicito. Il provider usa HTTPS diretto e valida status, header, dimensione, codifica, struttura JSON e campi FoOlSlide prima di restituire o conservare il risultato. FlareSolverr resta indipendente dal servizio.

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

Il gateway invia `Cache-Control: no-store` al client e mantiene la propria cache in memoria. Origine e token vengono salvati insieme con l’API di stato sicuro di Paperback. Ogni installazione della fonte gestisce la propria configurazione. I test Node verificano l’uso dell’API e il salvataggio del modulo. La persistenza e il comportamento del redirect su iPhone richiedono prova nel client iOS.

- [Installazione Ubuntu, impostazioni Paperback e rollback](NETWORK_GATEWAY_SETUP.md)
- [Threat model e controlli](NETWORK_GATEWAY_SECURITY.md)
- [Test, benchmark e checklist iPhone](NETWORK_GATEWAY_TESTING.md)
- [Compatibilità delle fonti e audit](NETWORK_GATEWAY_AUDIT.md)

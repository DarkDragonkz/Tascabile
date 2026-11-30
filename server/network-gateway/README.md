# Tascabile Network Gateway

Servizio personale e opzionale Node.js 24. Offre il catalogo Juin Jutsu (`GET /v1/juinjutsu/catalog?page=N`, con un endpoint FoOlSlide autorizzato) e le sessioni delle fonti del registro (`POST /v1/sources/{id}/fetch`, oggi BatCave), con cookie rinnovati da FlareSolverr quando la fonte chiede una verifica. Tutto è disattivato finché l’operatore non lo configura, e in Paperback la modalità predefinita è Nativa.

- [Contratto API, sicurezza, installazione, Caddy e rollback](../../docs/NETWORK_GATEWAY.md)
- [Test, smoke test BatCave (`smoke-batcave.mjs`) e protocollo iPhone](../../docs/NETWORK_GATEWAY_TESTING.md)

Per un controllo locale con Node.js 24, genera un token per il processo, avvia il servizio con il catalogo disabilitato e prova la health check da un altro terminale.

```bash
GATEWAY_TOKEN="$(openssl rand -hex 32)" node main.ts
curl --fail --silent --show-error http://127.0.0.1:8787/healthz
```

# Tascabile Network Gateway

Servizio opzionale Node.js 24 per il catalogo Juin Jutsu. `GET /v1/juinjutsu/catalog?page=N` è disponibile quando l’operatore configura un endpoint FoOlSlide autorizzato. La modalità predefinita in Paperback è Nativa.

- [Contratto API, sicurezza, installazione, Caddy e rollback](../../docs/NETWORK_GATEWAY.md)
- [Test e protocollo iPhone](../../docs/NETWORK_GATEWAY_TESTING.md)

Per un controllo locale con Node.js 24, genera un token per il processo, avvia il servizio con il catalogo disabilitato e prova la health check da un altro terminale.

```bash
GATEWAY_TOKEN="$(openssl rand -hex 32)" node main.ts
curl --fail --silent --show-error http://127.0.0.1:8787/healthz
```

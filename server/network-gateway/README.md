# Tascabile Network Gateway

Servizio Node.js 24 per consultare un catalogo Juin Jutsu compatibile con FoOlSlide tramite un endpoint HTTPS autorizzato. Il registro include una singola operazione, `GET /v1/juinjutsu/catalog?page=N`. L’operazione è disabilitata finché l’operatore configura un upstream. Paperback mantiene il percorso nativo per le altre operazioni.

- [Architettura e contratto API](../../docs/NETWORK_GATEWAY.md)
- [Installazione su Ubuntu e configurazione Paperback](../../docs/NETWORK_GATEWAY_SETUP.md)
- [Threat model e limiti](../../docs/NETWORK_GATEWAY_SECURITY.md)
- [Test e protocollo iPhone](../../docs/NETWORK_GATEWAY_TESTING.md)

Per un controllo locale con Node.js 24, genera un token per il processo, avvia il servizio con il catalogo disabilitato e prova la health check da un altro terminale.

```bash
GATEWAY_TOKEN="$(openssl rand -hex 32)" node main.ts
curl --fail --silent --show-error http://127.0.0.1:8787/healthz
```

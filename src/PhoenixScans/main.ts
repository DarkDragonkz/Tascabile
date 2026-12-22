import { isAdult, not, updatedWithin } from "../FansubGeneric/catalog";
import { FansubExtension } from "../FansubGeneric/main";
import pbconfig from "./pbconfig";

const isFresh = updatedWithin(120);

export const PhoenixScans = new FansubExtension({
  key: "phoenix",
  name: pbconfig.name,
  // Canonical host: phoenixscans.com answers every API call with a 301 to www.
  siteUrl: "https://www.phoenixscans.com",
  sections: [
    {
      id: "phoenix_latest",
      title: "Ultime uscite",
      subtitle: "I capitoli più recenti di Phoenix Scans",
      layout: "updates",
      sort: "recent",
      limit: 24,
    },
    {
      id: "phoenix_fresh",
      title: "Serie calde",
      subtitle: "Aggiornate negli ultimi 120 giorni",
      layout: "featured",
      sort: "recent",
      filter: isFresh,
      fallbackLabel: "Serie aggiornata",
      toggle: {
        rowId: "fresh",
        stateKey: "phoenix.ui.showFresh",
        title: "Serie calde",
        subtitle: "Aggiornate negli ultimi 120 giorni",
      },
    },
    {
      id: "phoenix_catalog",
      title: "Catalogo Phoenix",
      subtitle: "Tutte le serie in ordine alfabetico",
      layout: "covers",
      sort: "title_asc",
      toggle: {
        rowId: "catalog",
        stateKey: "phoenix.ui.showCatalog",
        title: "Catalogo Phoenix",
        subtitle: "Tutte le serie in ordine alfabetico",
      },
    },
    {
      id: "phoenix_adult",
      title: "Contenuti 18+",
      subtitle: "Serie marcate come adulte dal reader",
      layout: "covers",
      sort: "recent",
      filter: isAdult,
      adultOnly: true,
      toggle: {
        rowId: "adult_section",
        stateKey: "phoenix.ui.showAdultSection",
        title: "Contenuti 18+",
        subtitle: "Solo se i contenuti per adulti non sono nascosti",
        enabled: false,
      },
    },
  ],
  filters: [
    {
      id: "freshness",
      title: "Aggiornamento",
      options: [
        { id: "all", title: "Qualsiasi data" },
        { id: "fresh", title: "Aggiornati negli ultimi 120 giorni", filter: isFresh },
        { id: "older", title: "Archivio meno recente", filter: not(isFresh) },
      ],
    },
    {
      id: "audience",
      title: "Classificazione",
      options: [
        { id: "all", title: "Tutti" },
        { id: "safe", title: "Non adulti", filter: not(isAdult) },
        { id: "adult", title: "Solo adulti", filter: isAdult },
      ],
    },
  ],
});

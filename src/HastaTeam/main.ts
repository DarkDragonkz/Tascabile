import { isAdult, not, updatedWithin } from "../FansubGeneric/catalog";
import { FansubExtension } from "../FansubGeneric/main";
import pbconfig from "./pbconfig";

const isCurrent = updatedWithin(3 * 365);

export const HastaTeam = new FansubExtension({
  key: "hasta",
  name: pbconfig.name,
  siteUrl: "https://reader.hastateam.com",
  sections: [
    {
      id: "hasta_latest",
      title: "Ultime uscite",
      subtitle: "Gli ultimi capitoli pubblicati da Hasta Team",
      layout: "updates",
      sort: "recent",
      limit: 24,
    },
    {
      id: "hasta_current",
      title: "Progetti recenti",
      subtitle: "Serie aggiornate negli ultimi tre anni",
      layout: "featured",
      sort: "recent",
      filter: isCurrent,
      fallbackLabel: "Progetto recente",
      toggle: {
        rowId: "current",
        stateKey: "hasta.ui.showCurrent",
        title: "Progetti recenti",
        subtitle: "Serie aggiornate negli ultimi tre anni",
      },
    },
    {
      id: "hasta_archive",
      title: "Archivio Hasta",
      subtitle: "Il catalogo storico completo",
      layout: "covers",
      sort: "title_asc",
      toggle: {
        rowId: "archive",
        stateKey: "hasta.ui.showArchive",
        title: "Archivio Hasta",
        subtitle: "Tutte le serie in ordine alfabetico",
      },
    },
  ],
  filters: [
    {
      id: "activity",
      title: "Attività",
      options: [
        { id: "all", title: "Tutto il catalogo" },
        { id: "current", title: "Aggiornati negli ultimi 3 anni", filter: isCurrent },
        { id: "archive", title: "Archivio storico", filter: not(isCurrent) },
      ],
    },
    {
      id: "audience",
      title: "Contenuti",
      options: [
        { id: "all", title: "Tutti" },
        { id: "safe", title: "Non adulti", filter: not(isAdult) },
        { id: "adult", title: "Solo adulti", filter: isAdult },
      ],
    },
  ],
});

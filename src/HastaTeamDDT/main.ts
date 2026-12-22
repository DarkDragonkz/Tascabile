import { not, updatedWithin } from "../FansubGeneric/catalog";
import { FansubExtension } from "../FansubGeneric/main";
import pbconfig from "./pbconfig";

const isRecent = updatedWithin(2 * 365);

export const HastaTeamDDT = new FansubExtension({
  key: "ddt",
  name: pbconfig.name,
  siteUrl: "https://ddt.hastateam.com",
  sections: [
    {
      id: "ddt_recent",
      title: "Volumi DDT recenti",
      subtitle: "Gli ultimi caricamenti dell'archivio",
      layout: "featured",
      sort: "recent",
      limit: 18,
      fallbackLabel: "Archivio DDT",
    },
    {
      id: "ddt_library",
      title: "Biblioteca DDT",
      subtitle: "Tutti i progetti in ordine alfabetico",
      layout: "covers",
      sort: "title_asc",
      toggle: {
        rowId: "library",
        stateKey: "ddt.ui.showLibrary",
        title: "Biblioteca DDT",
        subtitle: "Tutti i progetti in ordine alfabetico",
      },
    },
  ],
  filters: [
    {
      id: "period",
      title: "Archivio",
      options: [
        { id: "all", title: "Tutti i volumi" },
        { id: "recent", title: "Aggiornati negli ultimi 2 anni", filter: isRecent },
        { id: "historical", title: "Archivio precedente", filter: not(isRecent) },
      ],
    },
  ],
  defaultSort: "title_asc",
});

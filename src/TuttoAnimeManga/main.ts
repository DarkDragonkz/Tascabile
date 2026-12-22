import { not, titleIncludes, updatedWithin } from "../FansubGeneric/catalog";
import { FansubExtension } from "../FansubGeneric/main";
import pbconfig from "./pbconfig";

const isClassic = titleIncludes(
  "one piece",
  "naruto",
  "bleach",
  "detective conan",
  "fairy tail",
  "hunter",
  "gintama",
  "haikyuu",
  "claymore",
  "d.gray",
);
const isRecent = updatedWithin(365);

export const TuttoAnimeManga = new FansubExtension({
  key: "tam",
  name: pbconfig.name,
  siteUrl: "https://tuttoanimemanga.net",
  sections: [
    {
      id: "tam_latest",
      title: "Ultime uscite TAM",
      subtitle: "I capitoli più recenti del reader",
      layout: "updates",
      sort: "recent",
      limit: 24,
    },
    {
      id: "tam_classics",
      title: "Classici TAM",
      subtitle: "I titoli storici più riconoscibili dell'archivio",
      layout: "featured",
      sort: "recent",
      filter: isClassic,
      fallbackLabel: "Classico TAM",
      toggle: {
        rowId: "classics",
        stateKey: "tam.ui.showClassics",
        title: "Classici TAM",
        subtitle: "One Piece, Naruto, Bleach, Conan e altri titoli storici",
      },
    },
    {
      id: "tam_archive",
      title: "Archivio completo",
      subtitle: "Tutte le serie in ordine alfabetico",
      layout: "covers",
      sort: "title_asc",
      toggle: {
        rowId: "archive",
        stateKey: "tam.ui.showArchive",
        title: "Archivio completo",
        subtitle: "Tutte le serie in ordine alfabetico",
      },
    },
  ],
  filters: [
    {
      id: "focus",
      title: "Esplora",
      options: [
        { id: "all", title: "Tutto il catalogo" },
        { id: "recent", title: "Aggiornati nell'ultimo anno", filter: isRecent },
        { id: "classics", title: "Classici TAM", filter: isClassic },
        { id: "archive", title: "Archivio storico", filter: not(isRecent) },
      ],
    },
  ],
});

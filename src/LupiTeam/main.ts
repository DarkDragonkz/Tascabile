import { not, titleIncludes } from "../FansubGeneric/catalog";
import { FansubExtension } from "../FansubGeneric/main";
import pbconfig from "./pbconfig";

const isFlagship = titleIncludes("one piece", "berserk", "hunter", "dragon ball", "one punch man");

export const LupiTeam = new FansubExtension({
  key: "lupi",
  name: pbconfig.name,
  siteUrl: "https://lupiteam.net",
  sections: [
    {
      id: "lupi_latest",
      title: "Ultime uscite Lupi",
      subtitle: "Gli ultimi capitoli del team",
      layout: "updates",
      sort: "recent",
      limit: 20,
    },
    {
      id: "lupi_flagships",
      title: "Progetti di punta",
      subtitle: "Le serie simbolo di Lupi Team",
      layout: "featured",
      sort: "recent",
      filter: isFlagship,
      fallbackLabel: "Progetto di punta",
      toggle: {
        id: "flagships",
        stateKey: "lupi.ui.showFlagships",
        subtitle: "One Piece, Berserk, Hunter × Hunter e altre serie principali",
      },
    },
    {
      id: "lupi_archive",
      title: "Archivio del branco",
      subtitle: "Tutti i manga disponibili",
      layout: "covers",
      sort: "title_asc",
      toggle: {
        id: "archive",
        stateKey: "lupi.ui.showArchive",
        subtitle: "Tutte le serie in ordine alfabetico",
      },
    },
  ],
  filters: [
    {
      id: "focus",
      title: "Catalogo",
      options: [
        { id: "all", title: "Tutte le serie" },
        { id: "flagship", title: "Progetti di punta", filter: isFlagship },
        { id: "other", title: "Altri progetti", filter: not(isFlagship) },
      ],
    },
  ],
  filtersFooter:
    "“Progetti di punta” raccoglie One Piece, Berserk, Hunter × Hunter e le altre serie principali.",
});

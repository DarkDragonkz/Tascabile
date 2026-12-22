import { not, type ComicFilter } from "../FansubGeneric/catalog";
import { FansubExtension } from "../FansubGeneric/main";
import pbconfig from "./pbconfig";

const isGtoUniverse: ComicFilter = (comic) =>
  /\bGTO\b|great teacher|shonan|bad company|paradise lost|14 days/iu.test(comic.title);

export const GTOTheGreatSite = new FansubExtension({
  key: "gto",
  name: pbconfig.name,
  siteUrl: "https://reader.gtothegreatsite.net",
  sections: [
    {
      id: "gto_latest",
      title: "Ultime release",
      subtitle: "I capitoli pubblicati più di recente",
      layout: "updates",
      sort: "recent",
      limit: 20,
    },
    {
      id: "gto_universe",
      title: "Universo GTO",
      subtitle: "Onizuka e progetti collegati",
      layout: "featured",
      sort: "recent",
      filter: isGtoUniverse,
      fallbackLabel: "Universo GTO",
      toggle: {
        rowId: "show_universe",
        stateKey: "gto.ui.showUniverse",
        title: "Universo GTO",
        subtitle: "Onizuka e serie collegate",
      },
    },
    {
      id: "gto_other",
      title: "Altri progetti del team",
      subtitle: "Il resto del catalogo GTO The Great Site",
      layout: "covers",
      sort: "title_asc",
      filter: not(isGtoUniverse),
      toggle: {
        rowId: "show_other",
        stateKey: "gto.ui.showOtherProjects",
        title: "Altri progetti del team",
      },
    },
  ],
  filters: [
    {
      id: "focus",
      title: "Area del catalogo",
      options: [
        { id: "all", title: "Tutti i progetti" },
        { id: "gto", title: "Universo GTO", filter: isGtoUniverse },
        { id: "other", title: "Altri progetti del team", filter: not(isGtoUniverse) },
      ],
    },
  ],
  filtersFooter: "“Universo GTO” raccoglie le serie legate a Onizuka.",
});

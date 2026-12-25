import { readSwitch } from "../common/formRows";
import type { CatalogSort, ComicFilter } from "./catalog";

/** What each reader decides for itself: Home sections, their switches and the search filters. */
export interface FansubConfig {
  /** Prefix of section IDs, form IDs and saved preferences, e.g. "gto". Never change it. */
  key: string;
  name: string;
  /** Site root without trailing slash; the API is under `/api`. */
  siteUrl: string;
  sections: HomeSection[];
  filters: SearchFilter[];
  /** One line under the search filters, when they need explaining. */
  filtersFooter?: string;
  /** Order of the search results until another one is chosen; "recent" by default. */
  defaultSort?: CatalogSort;
}

export interface HomeSection {
  id: string;
  title: string;
  subtitle: string;
  /** Latest chapters, large banners or a plain cover carousel. */
  layout: "updates" | "featured" | "covers";
  sort: CatalogSort;
  filter?: ComicFilter;
  limit?: number;
  /** Banner text for a series without chapters. */
  fallbackLabel?: string;
  /** Never shown while adult series are hidden. */
  adultOnly?: boolean;
  /** Settings switch, titled like the section; sections without one are always shown. */
  toggle?: {
    id: string;
    /** `Application.getState` key: changing it would lose the user's choice. */
    stateKey: string;
    /** The section's own subtitle by default. */
    subtitle?: string;
    /** Shown until the user decides otherwise; true by default. */
    enabled?: boolean;
  };
}

/** A single choice; `options[0]` is the default and the only one without a filter. */
export interface SearchFilter {
  id: string;
  title: string;
  options: { id: string; title: string; filter?: ComicFilter }[];
}

export function hideAdultKey(config: FansubConfig): string {
  return `${config.key}.ui.hideAdult`;
}

export function hideAdult(config: FansubConfig): boolean {
  return readSwitch(hideAdultKey(config), false);
}

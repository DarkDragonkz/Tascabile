/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 Inkdex */
/* Modifications Copyright © 2026 DarkDragonkz */

import { DiscoverSectionType, type DiscoverSection } from "@paperback/types";

interface HomeSection extends DiscoverSection {
  subtitle: string;
  /** Setting that shows or hides the section. */
  stateKey: string;
  /** Shown until the user decides otherwise; true by default. */
  enabled?: boolean;
}

/** Home sections in order; "Per te" also needs at least one favourite genre. */
export const HOME_SECTIONS: HomeSection[] = [
  {
    id: "popular_section",
    title: "In tendenza",
    subtitle: "I capitoli più letti",
    type: DiscoverSectionType.featured,
    stateKey: "popular_section_enabled",
  },
  {
    id: "updated_section",
    title: "Ultimi capitoli",
    subtitle: "Ultimi capitoli pubblicati",
    type: DiscoverSectionType.chapterUpdates,
    stateKey: "update_section_enabled",
  },
  {
    id: "new_fav_type_section",
    title: "Per te",
    subtitle: "Nuove aggiunte dei tuoi generi preferiti",
    type: DiscoverSectionType.simpleCarousel,
    stateKey: "fav_section_enabled",
  },
  {
    id: "new_manga_section",
    title: "Nuove aggiunte",
    subtitle: "Le serie aggiunte più di recente",
    type: DiscoverSectionType.simpleCarousel,
    stateKey: "new_section_enabled",
  },
  {
    id: "mese_section",
    title: "Più letti del mese",
    subtitle: "I più letti del mese su MangaWorld",
    type: DiscoverSectionType.prominentCarousel,
    stateKey: "mese_section_enabled",
  },
  {
    id: "most_read_section",
    title: "Più letti",
    subtitle: "I titoli più popolari",
    type: DiscoverSectionType.simpleCarousel,
    stateKey: "most_read_section_enabled",
    enabled: false,
  },
  {
    id: "type_section",
    title: "Esplora per tipologia",
    subtitle: "Manga, manhwa, manhua e altro",
    type: DiscoverSectionType.genres,
    stateKey: "type_section_enabled",
  },
  {
    id: "genre_section",
    title: "Esplora per genere",
    subtitle: "Trova nuovi titoli per genere",
    type: DiscoverSectionType.genres,
    stateKey: "genre_section_enabled",
  },
];

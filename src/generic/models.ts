/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 Inkdex */
/* Modifications Copyright © 2026 DarkDragonkz */

export type MangaMetadata = {
  page?: number;
};

export type MangaWorldSearchMetadata = {
  genres?: Record<string, "included" | "excluded">;
  types?: Record<string, "included" | "excluded">;
  status?: string;
  year?: string;
};

export type OptionItem = {
  value: string;
  id: string;
};

/** `mangaId` is `<number>/<slug>`, the ID of library entries; genres are always slugs. */
export interface SeriesCard {
  mangaId: string;
  title: string;
  image: string;
  type: string;
}

export interface TrendingChapter extends SeriesCard {
  chapter: string;
  status: string;
  summary: string;
  genres: string[];
}

export interface LatestChapter extends SeriesCard {
  chapterId: string;
  chapter: string;
}

export interface RankedSeries extends SeriesCard {
  reads: string;
}

export interface HomePage {
  trending: TrendingChapter[];
  latest: LatestChapter[];
  month: RankedSeries[];
  hasNextPage: boolean;
}

export interface ArchiveCard extends SeriesCard {
  authors: string;
  genres: string[];
}

export interface ArchivePage {
  cards: ArchiveCard[];
  /** Results declared by the site for the whole search. */
  total: number;
  hasNextPage: boolean;
}

export interface SeriesChapter {
  chapterId: string;
  name: string;
  volume: string;
  publishDate: Date | undefined;
}

export interface SeriesPage {
  title: string;
  alternativeTitles: string[];
  image: string;
  synopsis: string;
  genres: { id: string; title: string }[];
  /** Details box, by label in the singular and lower case: `autore`, `stato`, `fansub`… */
  facts: Record<string, string>;
  chapters: SeriesChapter[];
}

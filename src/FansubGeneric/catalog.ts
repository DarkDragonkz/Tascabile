import type { ComicListItem } from "./models";

export type CatalogSort = "recent" | "title_asc" | "title_desc" | "author";
export type ComicFilter = (comic: ComicListItem) => boolean;

const DAY_MS = 86_400_000;

/** Date of the latest chapter; undefined for series without one. */
export function comicDate(comic: ComicListItem): Date | undefined {
  const date = new Date(comic.last_chapter?.published_on ?? "");
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function timestamp(comic: ComicListItem): number {
  return comicDate(comic)?.getTime() ?? 0;
}

export function updatedWithin(days: number): ComicFilter {
  return (comic) => Date.now() - timestamp(comic) <= days * DAY_MS;
}

export function titleIncludes(...needles: string[]): ComicFilter {
  return (comic) => {
    const title = comic.title.toLocaleLowerCase("it");
    return needles.some((needle) => title.includes(needle));
  };
}

export function not(filter: ComicFilter): ComicFilter {
  return (comic) => !filter(comic);
}

export function isAdult(comic: { adult: number }): boolean {
  return comic.adult === 1;
}

export function sortCatalog(comics: ComicListItem[], sort: CatalogSort): ComicListItem[] {
  const byTitle = (a: ComicListItem, b: ComicListItem) => a.title.localeCompare(b.title, "it");
  const compare = {
    recent: (a, b) => timestamp(b) - timestamp(a),
    title_asc: byTitle,
    title_desc: (a, b) => byTitle(b, a),
    author: (a, b) => (a.author ?? "").localeCompare(b.author ?? "", "it"),
  } satisfies Record<CatalogSort, typeof byTitle>;
  return [...comics].sort(compare[sort] ?? compare.recent);
}

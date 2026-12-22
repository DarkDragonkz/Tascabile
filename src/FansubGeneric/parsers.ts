import { ContentRating, type Chapter, type MangaInfo, type SourceManga } from "@paperback/types";

import { detailInfo, formatCountIt, formatDateIt } from "../common/discover";
import { isAdult } from "./catalog";
import { chapterNumber, chapterTitle } from "./chapters";
import type { ComicDetail } from "./models";

function validDate(value: string): Date | undefined {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function contentRating(comic: { adult: number }): ContentRating {
  return isAdult(comic) ? ContentRating.ADULT : ContentRating.EVERYONE;
}

/** The API mixes absolute URLs (covers, pages) with paths (`/comics/<slug>`). */
export function absoluteUrl(siteUrl: string, rawUrl: string | undefined): string {
  const value = rawUrl?.trim() ?? "";
  if (!value) return "";
  if (value.startsWith("//")) return `https:${value}`;
  if (/^https?:\/\//iu.test(value)) return value.replace(/^http:/iu, "https:");
  return `${siteUrl}/${value.replace(/^\/+/u, "")}`;
}

export function toMangaInfo(comic: ComicDetail, siteUrl: string, sourceName: string): MangaInfo {
  return {
    thumbnailUrl: absoluteUrl(siteUrl, comic.thumbnail),
    synopsis: comic.description ?? "",
    primaryTitle: comic.title,
    secondaryTitles: comic.alt_titles,
    contentRating: contentRating(comic),
    status: comic.status ?? "",
    artist: comic.artist ?? "",
    author: comic.author ?? "",
    // The API rates 0-10 and returns null for unrated series.
    rating: typeof comic.rating === "number" ? comic.rating / 10 : undefined,
    tagGroups: [
      {
        id: "genres",
        title: "Generi",
        tags: comic.genres.map((tag) => ({ id: tag.slug, title: tag.name })),
      },
    ],
    shareUrl: absoluteUrl(siteUrl, comic.url) || undefined,
    additionalInfo: detailInfo({
      Fonte: sourceName,
      Lingua: "Italiano 🇮🇹",
      Target: comic.target ?? undefined,
      Capitoli: comic.chapters.length > 0 ? String(comic.chapters.length) : undefined,
      Visualizzazioni: typeof comic.views === "number" ? formatCountIt(comic.views) : undefined,
      "Ultimo aggiornamento": formatDateIt(validDate(comic.updated_at)),
    }),
  };
}

export function toChapters(
  { chapters }: ComicDetail,
  sourceManga: SourceManga,
  sourceName: string,
): Chapter[] {
  return chapters.map((chapter, index) => ({
    chapterId: chapter.url,
    sourceManga,
    langCode: chapter.language || "it",
    chapNum: chapterNumber(chapter) ?? 0,
    title: chapterTitle(chapter),
    version: chapter.teams[0]?.name ?? sourceName,
    // No volume rather than "Vol. 0" when the reader does not group chapters.
    volume: chapter.volume || undefined,
    publishDate: validDate(chapter.published_on),
    // The API lists chapters newest first, by chapter and part (24/10, 24/2, 24/1, 24):
    // keep that order, which chapter numbers alone cannot express from part 10 up.
    sortingIndex: chapters.length - index,
  }));
}

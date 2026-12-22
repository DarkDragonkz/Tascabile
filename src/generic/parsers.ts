/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 Inkdex */
/* Modifications Copyright © 2026 DarkDragonkz */

// Pages of the MangaWorld site rebuilt in December 2026. Plain data only: settings, ratings
// and Paperback items are handled in `main.ts`.
import * as cheerio from "cheerio";

import type {
  ArchivePage,
  HomePage,
  OptionItem,
  SeriesCard,
  SeriesChapter,
  SeriesPage,
} from "./models";
import { normalizeFilterValue } from "./preferences";

type Selection = ReturnType<cheerio.CheerioAPI>;

const MONTHS =
  "gennaio febbraio marzo aprile maggio giugno luglio agosto settembre ottobre novembre dicembre";

export class PageFormatError extends Error {
  constructor(what: string) {
    super(`MangaWorld: ${what}. Il sito potrebbe essere cambiato o non disponibile.`);
    this.name = "PageFormatError";
  }
}

/**
 * Only the page's `<main>`: menus repeat every genre link and are never needed. Together
 * with htmlparser2 this halves the parsing time, over a second for a long series.
 */
function loadMain(html: string): cheerio.CheerioAPI {
  const start = html.indexOf("<main");
  const end = html.indexOf("</main>", start);
  return cheerio.load(start < 0 ? html : html.slice(start, end < 0 ? undefined : end), {
    xml: { xmlMode: false, decodeEntities: true },
  });
}

function textOf(element: Selection): string {
  return element.text().replace(/\s+/gu, " ").trim();
}

function imageOf(element: Selection): string {
  return (element.first().attr("src") ?? "").trim().replace(/^(?:http:)?\/\//iu, "https://");
}

function mangaIdOf(href: string | undefined): string | undefined {
  return href?.match(/\/manga\/(\d+\/[^/?#]+)/u)?.[1];
}

function chapterIdOf(href: string | undefined): string | undefined {
  return href?.match(/\/read\/([^/?#]+)/u)?.[1];
}

/** `genre=slice-of-life` → "slice-of-life". */
function linkValue(href: string | undefined, name: string): string | undefined {
  const value = href?.match(new RegExp(`[?&]${name}=([^&#]+)`, "u"))?.[1];
  return value ? decodeURIComponent(value) : undefined;
}

function genresIn($: cheerio.CheerioAPI, scope: Selection): SeriesPage["genres"] {
  return scope
    .find("a[href*='genre=']")
    .toArray()
    .flatMap((element) => {
      const id = linkValue($(element).attr("href"), "genre");
      return id ? [{ id, title: textOf($(element)) }] : [];
    });
}

/** Reads every series of a list; elements without a link, a title or a cover are skipped. */
function readSeries<T extends object>(
  $: cheerio.CheerioAPI,
  selectors: { item: string; title: string; image: string; type: string },
  extra: (item: Selection) => T,
): (SeriesCard & T)[] {
  return $(selectors.item)
    .toArray()
    .flatMap((element) => {
      const item = $(element);
      const mangaId = mangaIdOf(item.find("a[href*='/manga/']").first().attr("href"));
      const title = textOf(item.find(selectors.title).first());
      const image = imageOf(item.find(selectors.image));
      if (!mangaId || !title || !image) return [];
      const type = textOf(item.find(selectors.type).first());
      return [{ mangaId, title, image, type, ...extra(item) }];
    });
}

function hasNextPage($: cheerio.CheerioAPI): boolean {
  return $("#pager a[rel='next']").length > 0;
}

export function parseHome(html: string): HomePage {
  const $ = loadMain(html);
  return {
    trending: readSeries(
      $,
      {
        item: "#hero article.slide",
        title: ".slide-title",
        image: ".slide-cover img",
        type: ".slide-meta > span",
      },
      (slide) => ({
        chapter: textOf(slide.find(".slide-chapter")),
        // Type, status, year, author.
        status: textOf(slide.find(".slide-meta > span").eq(1)),
        summary: textOf(slide.find(".slide-plot")),
        genres: genresIn($, slide).map((genre) => genre.id),
      }),
    ),
    latest: readSeries(
      $,
      {
        item: "#latest-grid article.card",
        title: ".card-title",
        image: ".card-cover img",
        type: ".tag",
      },
      (card) => {
        const chapter = card.find("a[href*='/read/']").first();
        return {
          chapterId: chapterIdOf(chapter.attr("href")) ?? "",
          // "Vol. 18 - Capitolo 180": the visible label has both "Capitolo" and "Cap.".
          chapter: (chapter.attr("title") ?? "").replace(/^Vol\.\s*\S+\s*-\s*/u, "").trim(),
        };
      },
    ).filter((card) => card.chapterId),
    month: readSeries(
      $,
      {
        item: "#top-panel-month li",
        title: ".top-name",
        image: ".top-cover img",
        type: ".top-meta",
      },
      (row) => ({ reads: textOf(row.find(".top-views > strong").first()) }),
    ),
    hasNextPage: hasNextPage($),
  };
}

export function parseArchive(html: string): ArchivePage {
  const $ = loadMain(html);
  const total = textOf($(".filters-count")).match(/[\d.]+/u)?.[0];
  if (total === undefined) throw new PageFormatError("elenco delle serie non riconosciuto");
  return {
    cards: readSeries(
      $,
      {
        item: "article.archive-card",
        title: ".card-title",
        image: ".card-cover img",
        type: ".tag",
      },
      (card) => ({
        authors: card
          .find("a[href*='author=']")
          .toArray()
          .map((element) => textOf($(element)))
          .join(", "),
        genres: genresIn($, card).map((genre) => genre.id),
      }),
    ),
    total: Number(total.replaceAll(".", "")),
    hasNextPage: hasNextPage($),
  };
}

/** Options of the archive form, in the order of the given field names. */
export function parseFilterOptions(html: string, names: readonly string[]): OptionItem[][] {
  const $ = loadMain(html);
  return names.map((name) =>
    $(`form[data-filters] input[name='${name}']`)
      .toArray()
      .flatMap((element) => {
        const id = $(element).attr("value");
        const value = textOf($(element).closest("label"));
        return id && value ? [{ id, value }] : [];
      }),
  );
}

export function parseSeries(html: string): SeriesPage {
  const $ = loadMain(html);
  const title = textOf($("h1.manga-title"));
  const chapterBox = $("#capitoli");
  if (!title || chapterBox.length === 0) {
    throw new PageFormatError("scheda della serie non riconosciuta");
  }

  const facts: SeriesPage["facts"] = {};
  $("dl.manga-facts > div").each((_, element) => {
    const row = $(element);
    // "Autori:" and "Artisti:" when there are more than one.
    const label = textOf(row.find("dt"))
      .toLowerCase()
      .replace(/:$/u, "")
      .replace(/^autori$/u, "autore")
      .replace(/^artisti$/u, "artista");
    facts[label] = textOf(row.find("dd")).replace(/\s+,/gu, ",");
  });

  // In page order: volume names, then their chapters; loose chapters have no volume.
  const chapters: SeriesChapter[] = [];
  let volume = "";
  chapterBox.find(".volume-name, .single-chapters, li.ch-row").each((_, element) => {
    const item = $(element);
    if (!item.is("li")) {
      volume = item.is(".volume-name") ? textOf(item) : "";
      return;
    }
    const chapterId = chapterIdOf(item.find("a[href*='/read/']").first().attr("href"));
    if (!chapterId) return;
    chapters.push({
      chapterId,
      name: textOf(item.find(".ch-name")),
      volume,
      publishDate: parseItalianDate(textOf(item.find(".ch-date"))),
    });
  });

  const declared = Number(textOf($(".chapters-head .panel-sub").first()).match(/^\d+/u)?.[0] ?? 0);
  if (chapters.length === 0 && declared > 0) {
    throw new PageFormatError("elenco dei capitoli non riconosciuto");
  }

  const alternative = $("p.manga-alt");
  alternative.find("strong").remove();
  return {
    title,
    alternativeTitles: textOf(alternative)
      .split(", ")
      .map((item) => item.trim())
      .filter(Boolean),
    image: imageOf($(".manga-cover img")),
    synopsis: textOf($("p.manga-plot")),
    genres: genresIn($, $(".manga-info ul.hero-chips")),
    facts,
    chapters,
  };
}

/** Every page of a chapter, checked against the total written by the reader ("1 / 20"). */
export function parseReader(html: string): string[] {
  const $ = loadMain(html);
  const pages = $("img.reader-page")
    .toArray()
    .map((element) => imageOf($(element)));
  if (pages.length === 0 || !pages.every((page) => page.startsWith("https://"))) {
    throw new PageFormatError("nessuna pagina valida trovata per questo capitolo");
  }
  const declared = Number(textOf($(".reader-pill-page")).match(/\/\s*(\d+)$/u)?.[1] ?? 0);
  if (declared > 0 && declared !== pages.length) {
    throw new PageFormatError(
      `elenco delle pagine incompleto (${pages.length} di ${declared} trovate)`,
    );
  }
  return pages;
}

/**
 * Genres of a series from its RSS feed, a couple of KB instead of the whole series page.
 * Each chapter lists the type first, then the genres; undefined for a feed without chapters.
 */
export function parseFeedGenres(xml: string): string[] | undefined {
  const item = xml.match(/<item>[\s\S]*?<\/item>/u)?.[0];
  const categories = [...(item ?? "").matchAll(/<category>([^<]+)<\/category>/gu)];
  if (categories.length === 0) return undefined;
  return categories.slice(1).map((match) => normalizeFilterValue(match[1] ?? ""));
}

/** "22 Dicembre 2026" at midnight, local time. */
function parseItalianDate(value: string): Date | undefined {
  const [, day, name = "", year] = value.toLowerCase().match(/(\d{1,2})\s+(\S+)\s+(\d{4})/u) ?? [];
  const month = MONTHS.split(" ").indexOf(name);
  return month < 0 ? undefined : new Date(Number(year), month, Number(day));
}

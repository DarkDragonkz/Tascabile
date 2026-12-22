/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 Inkdex */
/* Modifications Copyright © 2026 DarkDragonkz */

import { PaperbackInterceptor, URL, type Request, type Response } from "@paperback/types";

import { RequestCache } from "../common/requestCache";

/** Any national domain: the site has already moved from `.in` to `.mx` and `.me`. */
const MANGAWORLD_URL = /^https?:\/\/(?:(www|cdn)\.)?mangaworld\.[a-z]{2,}(?:[/?#]|$)/u;

export interface ArchiveQuery {
  title?: string;
  genres?: string[];
  excludedGenres?: string[];
  types?: string[];
  status?: string;
  year?: string;
  sort?: string;
}

export class Requests {
  private readonly cache = new RequestCache<unknown>();

  constructor(private readonly baseUrl: string) {}

  archiveUrl(page: number, query: ArchiveQuery): string {
    const url = new URL(this.baseUrl).addPathComponent("archive");
    const set = (name: string, value: string | string[] | undefined) => {
      if (value?.length) url.setQueryItem(name, value);
    };
    set("keyword", query.title?.trim());
    set("genre", query.genres);
    set("exclude", query.excludedGenres);
    set("type", query.types);
    set("status", query.status);
    set("year", query.year);
    set("sort", query.sort);
    url.setQueryItem("page", String(page));
    return url.toString();
  }

  clearCache(): void {
    this.cache.clear();
  }

  /**
   * A page read once: the cache keeps the parsed result, shared by every section or screen
   * that asks for the same URL. One URL must always be read with the same parser.
   */
  async page<T>(url: string, cacheSeconds: number, parse: (html: string) => T): Promise<T> {
    return (await this.cache.get(url, cacheSeconds, async () =>
      parse(await this.fetchText(url)),
    )) as T;
  }

  async fetchText(url: string): Promise<string> {
    const [response, data] = await Application.scheduleRequest({ url, method: "GET" });
    if (response.status >= 400) throw new Error(`MangaWorld HTTP ${response.status}: ${url}`);
    return Application.arrayBufferToUTF8String(data);
  }
}

export class MainInterceptor extends PaperbackInterceptor {
  constructor(
    id: string,
    private readonly baseUrl: string,
  ) {
    super(id);
  }

  override async interceptRequest(request: Request): Promise<Request> {
    const host = request.url.match(MANGAWORLD_URL);
    if (!host) return request;
    const isImage = host[1] === "cdn" || request.url.includes("/thumbs/");
    request.headers = {
      ...request.headers,
      Accept: isImage
        ? "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8"
        : "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "it-IT,it;q=0.9,en;q=0.7",
      Referer: `${this.baseUrl}/`,
      "User-Agent": await Application.getDefaultUserAgent(),
    };
    return request;
  }

  override async interceptResponse(
    _request: Request,
    _response: Response,
    data: ArrayBuffer,
  ): Promise<ArrayBuffer> {
    return data;
  }
}

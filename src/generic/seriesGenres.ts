/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 DarkDragonkz */

const STATE_KEY = "series-genres";
const MAX_SERIES = 800;
const MAX_AGE_DAYS = 30;

/** Day the genres were read, then the genres. */
type Entry = [day: number, ...genres: string[]];

const today = () => Math.floor(Date.now() / 86_400_000);

/**
 * Genres of the series already seen. "Ultimi capitoli" and the ranking do not show them, but
 * hidden genres and 18+ ratings need them: each series is asked once, then remembered.
 */
export class SeriesGenres {
  private entries: Map<string, Entry> | undefined;
  private changed = false;

  constructor(private readonly lookup: (mangaId: string) => Promise<string[]>) {}

  /** Genres found on a page that lists them, at no extra cost. */
  learn(mangaId: string, genres: string[]): void {
    const entries = this.load();
    if (entries.get(mangaId)?.join() === [today(), ...genres].join()) return;
    entries.delete(mangaId);
    entries.set(mangaId, [today(), ...genres]);
    this.changed = true;
  }

  /** Genres by series. Fails only when nothing is known because every request failed. */
  async resolve(mangaIds: string[]): Promise<Map<string, string[]>> {
    const entries = this.load();
    const missing = [...new Set(mangaIds)].filter(
      (id) => (entries.get(id)?.[0] ?? 0) < today() - MAX_AGE_DAYS,
    );
    const results = await Promise.allSettled(
      missing.map(async (id) => this.learn(id, await this.lookup(id))),
    );
    this.save();

    const known = new Map<string, string[]>();
    for (const id of mangaIds) {
      const [, ...genres] = entries.get(id) ?? [];
      if (entries.has(id)) known.set(id, genres as string[]);
    }
    const failure = results.find((result) => result.status === "rejected");
    if (known.size === 0 && failure) throw failure.reason;
    return known;
  }

  private load(): Map<string, Entry> {
    if (this.entries) return this.entries;
    try {
      this.entries = new Map(
        Object.entries(JSON.parse(String(Application.getState(STATE_KEY))) as object).filter(
          ([, entry]) => Array.isArray(entry) && typeof entry[0] === "number",
        ),
      );
    } catch {
      this.entries = new Map();
    }
    return this.entries;
  }

  private save(): void {
    if (!this.changed || !this.entries) return;
    this.changed = false;
    // The least recently seen series go first.
    for (const id of [...this.entries.keys()].slice(0, -MAX_SERIES)) this.entries.delete(id);
    Application.setState(JSON.stringify(Object.fromEntries(this.entries)), STATE_KEY);
  }
}

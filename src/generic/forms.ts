/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 Inkdex */
/* Modifications Copyright © 2026 DarkDragonkz */

import { ButtonRow, Form, LabelRow, NavigationRow, Section, SelectRow } from "@paperback/types";

import { SwitchRow } from "../common/formRows";
import { filters } from "./filters";
import type { MangaWorldSource } from "./main";
import type { OptionItem } from "./models";
import { parseHome } from "./parsers";
import { isGenreHidden, listSetting } from "./preferences";
import { HOME_SECTIONS } from "./sections";

type Row = ReturnType<SwitchRow["row"]> | ReturnType<ListRow["row"]>;

/** A saved list of filter IDs, shown only when the site's options are known. */
class ListRow {
  constructor(
    private readonly key: string,
    private readonly onChange: () => void,
  ) {}

  async update(value: string[]): Promise<void> {
    Application.setState(value, this.key);
    Application.invalidateDiscoverSections();
    this.onChange();
  }

  row(
    title: string,
    options: OptionItem[],
    {
      max = options.length,
      subtitle,
      hidden = false,
    }: { max?: number; subtitle?: string; hidden?: boolean } = {},
  ) {
    return SelectRow(this.key, {
      title,
      subtitle,
      value: listSetting(this.key),
      options: options.map(({ id, value }) => ({ id, title: value })),
      minItemCount: 0,
      maxItemCount: Math.min(max, options.length),
      onValueChange: Application.Selector(this as ListRow, "update"),
      // Never offer an empty list: confirming it would clear the saved choice.
      isHidden: hidden || options.length === 0,
    });
  }
}

class HomeSettings extends Form {
  private readonly changed = () => this.reloadForm();
  private readonly favoriteGenres = new ListRow("fav_tags_new", this.changed);
  private readonly switches = new Map(
    HOME_SECTIONS.map((section) => [
      section.id,
      new SwitchRow({ ...section, id: section.stateKey }, this.changed),
    ]),
  );

  private rows(...sectionIds: string[]): Row[] {
    return sectionIds.flatMap((id) => this.switches.get(id)?.row() ?? []);
  }

  override getSections() {
    const genres = filters.genres.filter((item) => !isGenreHidden(item.id));
    return [
      Section(
        { id: "home_primary", footer: "Scegli quali sezioni mostrare nella Home." },
        this.rows("popular_section", "updated_section"),
      ),
      Section(
        {
          id: "home_personal",
          footer: "Scegli almeno un genere per mostrare “Per te” nella Home.",
        },
        [
          ...this.rows("new_fav_type_section"),
          this.favoriteGenres.row("Generi preferiti", genres, {
            max: 8,
            subtitle: "Seleziona fino a 8 generi",
            hidden: !this.switches.get("new_fav_type_section")?.value,
          }),
        ],
      ),
      Section(
        { id: "home_catalog", footer: "La classifica generale è facoltativa." },
        this.rows("new_manga_section", "mese_section", "most_read_section"),
      ),
      Section("home_explore", this.rows("type_section", "genre_section")),
    ];
  }
}

class SearchSettings extends Form {
  private readonly defaultType = new ListRow("def_type", () => this.reloadForm());

  override getSections() {
    return [
      Section(
        {
          id: "search_defaults",
          footer: "Scegli la tipologia da usare nelle nuove ricerche.",
        },
        [this.defaultType.row("Tipologia predefinita", filters.types, { max: 1 })],
      ),
    ];
  }
}

class ContentSettings extends Form {
  private readonly hiddenGenres = new ListRow("hide_tags", () => this.reloadForm());
  private readonly hiddenTypes = new ListRow("hide_type", () => this.reloadForm());

  override getSections() {
    return [
      Section(
        {
          id: "search_hidden",
          footer: "Questi filtri si applicano alla Home e alla ricerca.",
        },
        [
          this.hiddenGenres.row("Generi nascosti", filters.genres),
          this.hiddenTypes.row("Tipologie nascoste", filters.types),
        ],
      ),
    ];
  }
}

class MaintenanceSettings extends Form {
  private status = "Nessuna verifica eseguita";

  constructor(private readonly source: MangaWorldSource) {
    super();
  }

  override getSections() {
    return [
      Section(
        {
          id: "maintenance",
          footer: "Se i dati sembrano vecchi, aggiorna i filtri o svuota la cache.",
        },
        [
          LabelRow("status", {
            title: "Stato",
            value: this.status,
          }),
          ButtonRow("test_site", {
            title: "Verifica connessione a MangaWorld",
            onSelect: Application.Selector(this as MaintenanceSettings, "testSite"),
          }),
          ButtonRow("refresh_filters", {
            title: "Aggiorna filtri adesso",
            onSelect: Application.Selector(this as MaintenanceSettings, "refreshFilters"),
          }),
          ButtonRow("clear_network_cache", {
            title: "Svuota cache di rete",
            onSelect: Application.Selector(this as MaintenanceSettings, "clearNetworkCache"),
          }),
        ],
      ),
    ];
  }

  async testSite(): Promise<void> {
    this.status = "Verifica in corso…";
    this.reloadForm();
    try {
      this.source.requestManager.clearCache();
      const home = parseHome(await this.source.requestManager.fetchText(this.source.baseUrl));
      // A successful HTTP response can still be a challenge or an error page.
      this.status =
        home.trending.length > 0 && home.latest.length > 0
          ? "MangaWorld raggiungibile"
          : "Risposta inattesa: riprova o verifica il sito";
    } catch {
      this.status = "MangaWorld non raggiungibile";
    }
    this.reloadForm();
  }

  async refreshFilters(): Promise<void> {
    this.status = "Aggiornamento filtri…";
    this.reloadForm();
    this.source.requestManager.clearCache();
    try {
      await this.source.loadFilters(true);
      this.status = "Filtri aggiornati";
      Application.invalidateDiscoverSections();
    } catch {
      this.status = "Aggiornamento non riuscito. Riprova.";
    } finally {
      this.reloadForm();
    }
  }

  async clearNetworkCache(): Promise<void> {
    this.source.requestManager.clearCache();
    this.status = "Cache di rete svuotata";
    this.reloadForm();
  }
}

export class Forms extends Form {
  constructor(private readonly source: MangaWorldSource) {
    super();
  }

  override getSections() {
    return [
      Section(
        {
          id: "overview",
          footer:
            filters.genres.length > 0
              ? undefined
              : "Filtri non disponibili: apri “Risoluzione problemi” e aggiornali.",
        },
        [
          NavigationRow("home_settings", {
            title: "Personalizza Home",
            subtitle: "Sezioni e generi preferiti",
            form: new HomeSettings(),
          }),
          NavigationRow("search_settings", {
            title: "Preferenze di ricerca",
            subtitle: "Tipologia predefinita",
            form: new SearchSettings(),
          }),
          NavigationRow("content_settings", {
            title: "Contenuti e filtri",
            subtitle: "Generi e tipologie nascosti",
            form: new ContentSettings(),
          }),
          NavigationRow("maintenance_settings", {
            title: "Risoluzione problemi",
            subtitle: "Connessione, cache e filtri",
            form: new MaintenanceSettings(this.source),
          }),
        ],
      ),
    ];
  }
}

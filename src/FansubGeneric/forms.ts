import {
  AdvancedSearchForm,
  ButtonRow,
  Form,
  LabelRow,
  Section,
  SelectRow,
  ToggleRow,
  type JSONObject,
} from "@paperback/types";

import { hideAdultKey, readSwitch, type FansubConfig } from "./config";

/** Saved by Paperback with the user's searches: option IDs by filter, plus `sort`. */
export type FansubSearchMeta = Record<string, string[]>;

const SORT_OPTIONS = [
  { id: "recent", title: "Ultima uscita" },
  { id: "title_asc", title: "Titolo A-Z" },
  { id: "title_desc", title: "Titolo Z-A" },
  { id: "author", title: "Autore A-Z" },
];

// Paperback calls a row back by object and method name, so each row has an object of its own.
class Choice {
  constructor(
    private readonly id: string,
    private readonly title: string,
    private readonly options: { id: string; title: string }[],
    public value: string[],
    private readonly onChange: () => void,
  ) {}

  async update(value: string[]): Promise<void> {
    this.value = value;
    this.onChange();
  }

  row() {
    return SelectRow(this.id, {
      title: this.title,
      value: this.value,
      options: this.options,
      minItemCount: 1,
      maxItemCount: 1,
      onValueChange: Application.Selector(this as Choice, "update"),
    });
  }
}

export class FansubSearchForm extends AdvancedSearchForm {
  private readonly choices: Map<string, Choice>;

  constructor(
    private readonly config: FansubConfig,
    meta: FansubSearchMeta | undefined,
  ) {
    super();
    const choice = (
      id: string,
      title: string,
      options: { id: string; title: string }[],
      fallback: string,
    ): [string, Choice] => [
      id,
      new Choice(
        id,
        title,
        options.map((option) => ({ id: option.id, title: option.title })),
        meta?.[id] ?? [fallback],
        () => this.reloadForm(),
      ),
    ];
    this.choices = new Map([
      ...config.filters.map(({ id, title, options }) =>
        choice(id, title, options, options[0]?.id ?? ""),
      ),
      choice("sort", "Ordina", SORT_OPTIONS, config.defaultSort ?? "recent"),
    ]);
  }

  getSearchQueryMetadata(): JSONObject {
    const searchMeta: FansubSearchMeta = {};
    for (const [id, choice] of this.choices) searchMeta[id] = choice.value;
    return { searchMeta };
  }

  override getSections() {
    return [
      Section(
        { id: `${this.config.key}_filters`, footer: this.config.filtersFooter },
        [...this.choices.values()].map((choice) => choice.row()),
      ),
    ];
  }
}

class Switch {
  constructor(
    private readonly rowId: string,
    private readonly stateKey: string,
    private readonly text: { title: string; subtitle?: string },
    private readonly enabled: boolean,
    private readonly onChange: () => void,
  ) {}

  async update(value: boolean): Promise<void> {
    Application.setState(value, this.stateKey);
    Application.invalidateDiscoverSections();
    this.onChange();
  }

  row() {
    return ToggleRow(this.rowId, {
      ...this.text,
      value: readSwitch(this.stateKey, this.enabled),
      onValueChange: Application.Selector(this as Switch, "update"),
    });
  }
}

export class FansubSettingsForm extends Form {
  private status = "Nessuna verifica eseguita";
  private readonly home: Switch[];
  private readonly hideAdult: Switch;

  constructor(
    private readonly config: FansubConfig,
    private readonly source: { checkApi(): Promise<boolean>; clearNetworkCache(): void },
  ) {
    super();
    const changed = () => this.reloadForm();
    this.home = config.sections.flatMap(({ toggle }) =>
      toggle
        ? new Switch(
            toggle.rowId,
            toggle.stateKey,
            { title: toggle.title, subtitle: toggle.subtitle },
            toggle.enabled ?? true,
            changed,
          )
        : [],
    );
    this.hideAdult = new Switch(
      "hide_adult",
      hideAdultKey(config),
      { title: "Nascondi contenuti per adulti" },
      false,
      changed,
    );
  }

  override getSections() {
    const { key, name } = this.config;
    return [
      Section(
        { id: `${key}_home`, footer: "Scegli quali sezioni mostrare nella Home." },
        this.home.map((item) => item.row()),
      ),
      Section({ id: `${key}_content`, footer: "Il filtro si applica alla Home e alla ricerca." }, [
        this.hideAdult.row(),
      ]),
      Section({ id: `${key}_maintenance`, footer: "Se i dati sembrano vecchi, svuota la cache." }, [
        LabelRow("status", { title: "Stato", value: this.status }),
        ButtonRow("test", {
          title: `Verifica connessione a ${name}`,
          onSelect: Application.Selector(this as FansubSettingsForm, "testConnection"),
        }),
        ButtonRow("clear", {
          title: "Svuota cache di rete",
          onSelect: Application.Selector(this as FansubSettingsForm, "clearCache"),
        }),
      ]),
    ];
  }

  async testConnection(): Promise<void> {
    this.status = "Verifica in corso…";
    this.reloadForm();
    this.status = (await this.source.checkApi()) ? "Sito raggiungibile" : "Sito non raggiungibile";
    this.reloadForm();
  }

  async clearCache(): Promise<void> {
    this.source.clearNetworkCache();
    this.status = "Cache di rete svuotata";
    this.reloadForm();
  }
}

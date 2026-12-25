import { SelectRow, ToggleRow } from "@paperback/types";

// Paperback calls a row back by object and method name and holds that object weakly: each
// row is an object of its own, and the form must keep it in a field.

/** A saved on/off preference; `fallback` until the user chooses. */
export function readSwitch(stateKey: string, fallback = true): boolean {
  const value = Application.getState(stateKey);
  return typeof value === "boolean" ? value : fallback;
}

interface SwitchOptions {
  id: string;
  /** `Application.getState` key: changing it would lose the user's choice. */
  stateKey: string;
  title: string;
  subtitle?: string;
  /** Value until the user chooses; true by default. */
  enabled?: boolean;
}

/** A switch that saves its preference and refreshes the Home. */
export class SwitchRow {
  constructor(
    private readonly options: SwitchOptions,
    private readonly onChange: () => void,
  ) {}

  get value(): boolean {
    return readSwitch(this.options.stateKey, this.options.enabled);
  }

  async update(value: boolean): Promise<void> {
    Application.setState(value, this.options.stateKey);
    Application.invalidateDiscoverSections();
    this.onChange();
  }

  row() {
    const { id, title, subtitle } = this.options;
    return ToggleRow(id, {
      title,
      subtitle,
      value: this.value,
      onValueChange: Application.Selector(this as SwitchRow, "update"),
    });
  }
}

/** A choice of one option, kept by the form until the search is run. */
export class ChoiceRow {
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
      onValueChange: Application.Selector(this as ChoiceRow, "update"),
    });
  }
}

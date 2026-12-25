import {
  ButtonRow,
  DiscoverSectionType,
  Form,
  InputRow,
  LabelRow,
  Section,
  type DiscoverSection,
} from "@paperback/types";

import { SwitchRow, readSwitch } from "../common/formRows";
import { BASE_URL_KEY, currentBaseUrl } from "../utils/mmrcms/settings";

/** Home sections in order, each with the row and the preference that show or hide it. */
const HOME_SECTIONS: (DiscoverSection & { rowId: string; stateKey: string })[] = [
  {
    id: "latest_section",
    title: "Latest Releases",
    type: DiscoverSectionType.simpleCarousel,
    rowId: "latest",
    stateKey: "readComicsOnline.ui.latest",
  },
  {
    id: "popular_section",
    title: "Most Viewed",
    type: DiscoverSectionType.featured,
    rowId: "popular",
    stateKey: "readComicsOnline.ui.popular",
  },
];

export function homeSections(): DiscoverSection[] {
  return HOME_SECTIONS.filter(({ stateKey }) => readSwitch(stateKey)).map(
    ({ id, title, type }) => ({ id, title, type }),
  );
}

function currentOverride(): string {
  const value = Application.getState(BASE_URL_KEY);
  return typeof value === "string" ? value : "";
}

export class ReadComicsOnlineSettingsForm extends Form {
  private readonly switches = HOME_SECTIONS.map(
    ({ rowId, title, stateKey }) =>
      new SwitchRow({ id: rowId, title, stateKey }, () => this.reloadForm()),
  );
  private override = currentOverride();

  async updateOverride(value: string): Promise<void> {
    this.override = value;
    Application.setState(value.trim(), BASE_URL_KEY);
    this.reloadForm();
  }

  async resetOverride(): Promise<void> {
    this.override = "";
    Application.setState("", BASE_URL_KEY);
    this.reloadForm();
  }

  async resetHome(): Promise<void> {
    for (const item of this.switches) await item.update(true);
  }

  override getSections() {
    return [
      Section(
        {
          id: "rco_home",
          footer: "Choose the sections you want on the source Home screen.",
        },
        [
          ...this.switches.map((item) => item.row()),
          ButtonRow("reset_home", {
            title: "Reset Home",
            onSelect: Application.Selector(this as ReadComicsOnlineSettingsForm, "resetHome"),
          }),
        ],
      ),
      Section(
        {
          id: "rco_connection",
          footer:
            "Only change the domain if the site moves. HTTP overrides are automatically upgraded to HTTPS.",
        },
        [
          InputRow("base_url", {
            title: "Custom domain",
            value: this.override,
            onValueChange: Application.Selector(
              this as ReadComicsOnlineSettingsForm,
              "updateOverride",
            ),
          }),
          LabelRow("effective", { title: "Current domain", value: currentBaseUrl() }),
          ButtonRow("reset_url", {
            title: "Reset default domain",
            onSelect: Application.Selector(this as ReadComicsOnlineSettingsForm, "resetOverride"),
          }),
        ],
      ),
    ];
  }
}

import { ButtonRow, Form, InputRow, LabelRow, Section, ToggleRow } from "@paperback/types";

import { BASE_URL_KEY, currentBaseUrl } from "../utils/mmrcms/settings";

const LATEST_KEY = "readComicsOnline.ui.latest";
const POPULAR_KEY = "readComicsOnline.ui.popular";

function readBool(key: string, fallback: boolean): boolean {
  const value = Application.getState(key);
  return typeof value === "boolean" ? value : fallback;
}

function currentOverride(): string {
  const value = Application.getState(BASE_URL_KEY);
  return typeof value === "string" ? value : "";
}

export class ReadComicsOnlineSettingsForm extends Form {
  private override = currentOverride();

  async updateLatest(value: boolean): Promise<void> {
    Application.setState(value, LATEST_KEY);
    Application.invalidateDiscoverSections();
    this.reloadForm();
  }

  async updatePopular(value: boolean): Promise<void> {
    Application.setState(value, POPULAR_KEY);
    Application.invalidateDiscoverSections();
    this.reloadForm();
  }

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
    Application.setState(true, LATEST_KEY);
    Application.setState(true, POPULAR_KEY);
    Application.invalidateDiscoverSections();
    this.reloadForm();
  }

  override getSections() {
    return [
      Section(
        {
          id: "rco_home",
          footer: "Choose the sections you want on the source Home screen.",
        },
        [
          ToggleRow("latest", {
            title: "Latest Releases",
            value: readBool(LATEST_KEY, true),
            onValueChange: Application.Selector(
              this as ReadComicsOnlineSettingsForm,
              "updateLatest",
            ),
          }),
          ToggleRow("popular", {
            title: "Most Viewed",
            value: readBool(POPULAR_KEY, true),
            onValueChange: Application.Selector(
              this as ReadComicsOnlineSettingsForm,
              "updatePopular",
            ),
          }),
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

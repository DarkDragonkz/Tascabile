import { ButtonRow, Form, Section, ToggleRow } from "@paperback/types";

import type { SourceGateway } from "../common/networkGateway";
import { NetworkGatewayControls } from "../common/networkGatewayForm";

const LATEST_KEY = "batcave.ui.latest";
const TOP_RATED_KEY = "batcave.ui.topRated";
const MOST_READ_KEY = "batcave.ui.mostRead";
const RECENTLY_ADDED_KEY = "batcave.ui.recentlyAdded";

function readBool(key: string, fallback: boolean): boolean {
  const value = Application.getState(key);
  return typeof value === "boolean" ? value : fallback;
}

export class BatCaveSettingsForm extends Form {
  private readonly gatewayControls: NetworkGatewayControls;

  constructor(gateway: SourceGateway) {
    super();
    this.gatewayControls = new NetworkGatewayControls(
      gateway,
      () => {
        Application.invalidateDiscoverSections();
        this.reloadForm();
      },
      () => this.reloadForm(),
    );
  }

  private update(key: string, value: boolean): void {
    Application.setState(value, key);
    Application.invalidateDiscoverSections();
    this.reloadForm();
  }

  async updateLatest(value: boolean): Promise<void> {
    this.update(LATEST_KEY, value);
  }

  async updateTopRated(value: boolean): Promise<void> {
    this.update(TOP_RATED_KEY, value);
  }

  async updateMostRead(value: boolean): Promise<void> {
    this.update(MOST_READ_KEY, value);
  }

  async updateRecentlyAdded(value: boolean): Promise<void> {
    this.update(RECENTLY_ADDED_KEY, value);
  }

  async resetHome(): Promise<void> {
    Application.setState(true, LATEST_KEY);
    Application.setState(true, TOP_RATED_KEY);
    Application.setState(true, MOST_READ_KEY);
    Application.setState(true, RECENTLY_ADDED_KEY);
    Application.invalidateDiscoverSections();
    this.reloadForm();
  }

  override getSections() {
    return [
      Section(
        {
          id: "batcave_home",
          footer: "Choose the BatCave sections you want on the source Home screen.",
        },
        [
          ToggleRow("latest", {
            title: "Latest Updates",
            subtitle: "Recently updated comics",
            value: readBool(LATEST_KEY, true),
            onValueChange: Application.Selector(this as BatCaveSettingsForm, "updateLatest"),
          }),
          ToggleRow("top_rated", {
            title: "Top Rated",
            value: readBool(TOP_RATED_KEY, true),
            onValueChange: Application.Selector(this as BatCaveSettingsForm, "updateTopRated"),
          }),
          ToggleRow("most_read", {
            title: "Most Read",
            value: readBool(MOST_READ_KEY, true),
            onValueChange: Application.Selector(this as BatCaveSettingsForm, "updateMostRead"),
          }),
          ToggleRow("recently_added", {
            title: "Recently Added",
            value: readBool(RECENTLY_ADDED_KEY, true),
            onValueChange: Application.Selector(this as BatCaveSettingsForm, "updateRecentlyAdded"),
          }),
          ButtonRow("reset_home", {
            title: "Reset BatCave Home",
            onSelect: Application.Selector(this as BatCaveSettingsForm, "resetHome"),
          }),
        ],
      ),
      this.gatewayControls.section(),
    ];
  }
}

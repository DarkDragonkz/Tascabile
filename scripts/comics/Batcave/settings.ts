import {
  ButtonRow,
  DiscoverSectionType,
  Form,
  Section,
  type DiscoverSection,
} from "@paperback/types";

import { SwitchRow, readSwitch } from "../common/formRows";
import type { SourceGateway } from "../common/networkGateway";
import { NetworkGatewayControls } from "../common/networkGatewayForm";

/** Home sections in order, each with the preference that shows or hides it. */
const HOME_SECTIONS: (DiscoverSection & { stateKey: string })[] = [
  {
    id: "latest",
    title: "Latest Updates",
    type: DiscoverSectionType.simpleCarousel,
    stateKey: "batcave.ui.latest",
  },
  {
    id: "top_rated",
    title: "Top Rated",
    type: DiscoverSectionType.featured,
    stateKey: "batcave.ui.topRated",
  },
  {
    id: "most_read",
    title: "Most Read",
    type: DiscoverSectionType.simpleCarousel,
    stateKey: "batcave.ui.mostRead",
  },
  {
    id: "recently_added",
    title: "Recently Added",
    type: DiscoverSectionType.simpleCarousel,
    stateKey: "batcave.ui.recentlyAdded",
  },
];

export function homeSections(): DiscoverSection[] {
  return HOME_SECTIONS.filter(({ stateKey }) => readSwitch(stateKey)).map(
    ({ id, title, type }) => ({ id, title, type }),
  );
}

export class BatCaveSettingsForm extends Form {
  private readonly changed = () => this.reloadForm();
  private readonly switches = HOME_SECTIONS.map(
    ({ id, title, stateKey }) => new SwitchRow({ id, title, stateKey }, this.changed),
  );
  private readonly gatewayControls: NetworkGatewayControls;

  constructor(gateway: SourceGateway) {
    super();
    this.gatewayControls = new NetworkGatewayControls(
      gateway,
      () => {
        Application.invalidateDiscoverSections();
        this.reloadForm();
      },
      this.changed,
    );
  }

  async resetHome(): Promise<void> {
    for (const item of this.switches) await item.update(true);
  }

  override getSections() {
    return [
      Section(
        {
          id: "batcave_home",
          footer: "Choose the BatCave sections you want on the source Home screen.",
        },
        [
          ...this.switches.map((item) => item.row()),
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

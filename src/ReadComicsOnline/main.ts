import type { DiscoverSection, Form, SortingOption } from "@paperback/types";

import { MMRCMSExtension } from "../utils/mmrcms/template";
import { ReadComicsOnlineSettingsForm, homeSections } from "./settings";

class ReadComicsOnlineExtension extends MMRCMSExtension {
  async getSettingsForm(): Promise<Form> {
    return new ReadComicsOnlineSettingsForm();
  }

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    return homeSections();
  }

  async getSortingOptions(): Promise<SortingOption[]> {
    return [
      { id: "latest", label: "Latest" },
      { id: "views", label: "Most Viewed" },
    ];
  }
}

export const ReadComicsOnline = new ReadComicsOnlineExtension();

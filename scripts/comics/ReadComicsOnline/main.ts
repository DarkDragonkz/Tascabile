import {
  DiscoverSectionType,
  type DiscoverSection,
  type Form,
  type SortingOption,
} from "@paperback/types";

import { MMRCMSExtension } from "../utils/mmrcms/template";
import { ReadComicsOnlineSettingsForm } from "./settings";

function readBool(key: string, fallback: boolean): boolean {
  const value = Application.getState(key);
  return typeof value === "boolean" ? value : fallback;
}

class ReadComicsOnlineExtension extends MMRCMSExtension {
  async getSettingsForm(): Promise<Form> {
    return new ReadComicsOnlineSettingsForm();
  }

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    const sections: DiscoverSection[] = [];
    if (readBool("readComicsOnline.ui.latest", true)) {
      sections.push({
        id: "latest_section",
        title: "Latest Releases",
        type: DiscoverSectionType.simpleCarousel,
      });
    }
    if (readBool("readComicsOnline.ui.popular", true)) {
      sections.push({
        id: "popular_section",
        title: "Most Viewed",
        type: DiscoverSectionType.featured,
      });
    }
    return sections;
  }

  async getSortingOptions(): Promise<SortingOption[]> {
    return [
      { id: "latest", label: "Latest" },
      { id: "views", label: "Most Viewed" },
    ];
  }
}

export const ReadComicsOnline = new ReadComicsOnlineExtension();

import { ContentRating, SourceIntents, type ExtensionInfo } from "@paperback/types";

import { BADGES } from "../common/badges";

export default {
  name: "BatCave",
  description:
    "English comics from BatCave with a dedicated Home, advanced search and a persistent Cloudflare session.",
  version: "1.4.12.13",
  icon: "icon.png",
  language: "en",
  contentRating: ContentRating.EVERYONE,
  capabilities: [
    SourceIntents.DISCOVER_SECTION_PROVIDING,
    SourceIntents.SEARCH_RESULT_PROVIDING,
    SourceIntents.CHAPTER_PROVIDING,
    SourceIntents.CLOUDFLARE_BYPASS_PROVIDING,
    SourceIntents.SETTINGS_FORM_PROVIDING,
  ],
  badges: [BADGES.comics, BADGES.english],
  developers: [{ name: "nicartjay" }, { name: "keiyoushi" }],
} satisfies ExtensionInfo;

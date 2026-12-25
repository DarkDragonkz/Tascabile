import { ContentRating, SourceIntents, type ExtensionInfo } from "@paperback/types";

import { BADGES } from "../common/badges";

export default {
  name: "Read Comics Online",
  description:
    "English comics from Read Comics Online with a dedicated Home, sortable browsing and a persistent Cloudflare session.",
  version: "1.4.15.12",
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

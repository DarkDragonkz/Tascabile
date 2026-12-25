/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 Inkdex */
/* Modifications Copyright © 2026 DarkDragonkz */

import { ContentRating, SourceIntents, type ExtensionInfo } from "@paperback/types";

import { BADGES } from "../common/badges";

export default {
  name: "MangaWorld",
  description:
    "Ampio catalogo italiano di manga, manhwa e manhua: In tendenza, ultimi capitoli, generi preferiti, ricerca avanzata e reader con tutte le pagine del capitolo.",
  version: "1.0.0-alpha.46",
  icon: "icon.png",
  language: "it",
  contentRating: ContentRating.EVERYONE,
  capabilities: [
    SourceIntents.CHAPTER_PROVIDING,
    SourceIntents.DISCOVER_SECTION_PROVIDING,
    SourceIntents.SEARCH_RESULT_PROVIDING,
    SourceIntents.SETTINGS_FORM_PROVIDING,
  ],
  badges: [BADGES.manga, BADGES.italian],
  developers: [{ name: "DarkDragonkz", github: "https://github.com/DarkDragonkz" }],
} satisfies ExtensionInfo;

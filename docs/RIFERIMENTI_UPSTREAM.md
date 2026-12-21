# ZIP di riferimento forniti dal proprietario

> Sezione spostata da `AGENTS.md` il 21 dicembre 2026 senza modificarne il testo.

Sono **materiale di studio**, non lo stato della repository e non codice da importare in blocco. Nel contesto di questa ricognizione gli ZIP contengono **43 sorgenti complete di `main.ts`**, oltre a moduli tecnici condivisi. Mappatura:

| ZIP / upstream | Sorgenti esemplificative | Utilità attuale |
| --- | --- | --- |
| `Catta1997-mangaworld-extensions.zip` / `Catta1997/mangaworld-extensions` | MangaWorld, MangaWorldAdult; `generic/` | Parser `$MC`, fallbacks, rete e configurazioni MangaWorld; codice di origine da rispettare. |
| `LucifersCircle-pirate.vodka-extensions.zip` / `LucifersCircle/pirate.vodka-extensions` | ReadComicOnline, VortexScans | Architettura modulare Comics; **ReadComicOnline non è attiva** in Tascabile. |
| `Catta1997-Sinon-Paperback-Extensions.zip` / `Catta1997/Sinon-Paperback-Extensions` | GTOTheGreatSite, HastaTeam, HastaTeamDDT, LupiTeam, PhoenixScans, TuttoAnimeManga, altre | Origine delle sei fonti fansub e di `FansubGeneric/`. |
| `nyzzik-extensions.zip` / `nyzzik/extensions` | AsuraScans | Esempi di form, interceptor, filtri, stato e URL builder. |
| `karrot0-KakarotExtension.zip` / `karrot0/KakarotExtension` | Batcave, ReadComicsOnline, ReadAllComics, Mangabuddy e altre | Riferimenti per Comics, reader, interceptor e tracking; **non sono l'upstream pinning attuale dei Comics generati**. |
| `Catta1997-general-extensions.zip` / `Catta1997/general-extensions` | MangaDex, MangaPlus, Webtoon, MangaKatana, WeebCentral e altre | Pattern di implementazione Paperback 0.9 e possibili fonti future, soggette a scelta e test. |

**Regola obbligatoria:** se gli ZIP sono estratti in `_reference_repos/`, la cartella rimane **locale**, non viene importata nel runtime né committata. Dal 25/10/2026 il `.gitignore` su `main` esclude `_reference_repos/` e le cartelle Comics generate; verificarlo comunque prima di collocarvi file. Non includere materiale upstream a caso in una PR. Controllare sempre licenze, attribuzioni e provenienza: MangaWorld ha intestazioni **GPL-3.0-or-later**; il repository principale è MIT e `THIRD_PARTY_NOTICES.md` documenta anche codice MIT proveniente da altri autori.

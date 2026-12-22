import {
  AdvancedSearchForm,
  InputRow,
  Section,
  SelectRow,
  type JSONObject,
} from "@paperback/types";

export interface BatCaveSearchMeta extends JSONObject {
  sort: string[];
  direction: string[];
  yearFrom: string;
  yearTo: string;
}

const SORT_OPTIONS = [
  { id: "", title: "Default" },
  { id: "editdate", title: "Last updated" },
  { id: "date", title: "Publication date" },
  { id: "rating", title: "Rating" },
  { id: "news_read", title: "Most read" },
  { id: "comm_num", title: "Most commented" },
  { id: "title", title: "Title" },
];

const DIRECTION_OPTIONS = [
  { id: "desc", title: "Descending" },
  { id: "asc", title: "Ascending" },
];

export class BatCaveSearchForm extends AdvancedSearchForm {
  private sort: string[];
  private direction: string[];
  private yearFrom: string;
  private yearTo: string;

  constructor(initialMeta?: BatCaveSearchMeta) {
    super();
    this.sort = initialMeta?.sort ?? [];
    this.direction = initialMeta?.direction ?? ["desc"];
    this.yearFrom = initialMeta?.yearFrom ?? "";
    this.yearTo = initialMeta?.yearTo ?? "";
  }

  async updateSort(value: string[]): Promise<void> {
    this.sort = value;
    this.reloadForm();
  }

  async updateDirection(value: string[]): Promise<void> {
    this.direction = value;
    this.reloadForm();
  }

  async updateYearFrom(value: string): Promise<void> {
    this.yearFrom = value;
    this.reloadForm();
  }

  async updateYearTo(value: string): Promise<void> {
    this.yearTo = value;
    this.reloadForm();
  }

  getSearchQueryMetadata(): JSONObject {
    return {
      searchMeta: {
        sort: this.sort,
        direction: this.direction,
        yearFrom: this.yearFrom,
        yearTo: this.yearTo,
      } satisfies BatCaveSearchMeta,
    };
  }

  override getSections() {
    return [
      Section(
        {
          id: "batcave_order",
          footer: "Browse BatCave's large comics archive without entering a title.",
        },
        [
          SelectRow("sort", {
            title: "Sort by",
            value: this.sort,
            options: SORT_OPTIONS,
            minItemCount: 0,
            maxItemCount: 1,
            onValueChange: Application.Selector(this as BatCaveSearchForm, "updateSort"),
          }),
          SelectRow("direction", {
            title: "Direction",
            value: this.direction,
            options: DIRECTION_OPTIONS,
            minItemCount: 1,
            maxItemCount: 1,
            onValueChange: Application.Selector(this as BatCaveSearchForm, "updateDirection"),
          }),
        ],
      ),
      Section(
        {
          id: "batcave_year",
          footer: "Limit archive browsing to a publication-year range.",
        },
        [
          InputRow("year_from", {
            title: "Year from",
            value: this.yearFrom,
            onValueChange: Application.Selector(this as BatCaveSearchForm, "updateYearFrom"),
          }),
          InputRow("year_to", {
            title: "Year to",
            value: this.yearTo,
            onValueChange: Application.Selector(this as BatCaveSearchForm, "updateYearTo"),
          }),
        ],
      ),
    ];
  }
}

import {
  ButtonRow,
  Form,
  InputRow,
  LabelRow,
  NavigationRow,
  Section,
  ToggleRow,
} from "@paperback/types";

import type { GatewayConnection } from "./networkGateway";

class NetworkGatewayConnectionForm extends Form {
  override readonly requiresExplicitSubmission = true;
  private origin: string;
  private token = "";

  constructor(
    private readonly gateway: GatewayConnection,
    private readonly saved: () => void,
  ) {
    super();
    this.origin = gateway.origin;
  }

  override getSections(): ReturnType<typeof Section>[] {
    return [
      Section(
        {
          id: "gateway_connection",
          footer: "Per un nuovo indirizzo, inserisci il relativo token.",
        },
        [
          InputRow("gateway_origin", {
            title: "Indirizzo HTTPS",
            value: this.origin,
            onValueChange: Application.Selector(
              this as NetworkGatewayConnectionForm,
              "updateOrigin",
            ),
          }),
          InputRow("gateway_token", {
            title: "Token di accesso",
            value: "",
            isSecureEntry: true,
            onValueChange: Application.Selector(
              this as NetworkGatewayConnectionForm,
              "updateToken",
            ),
          }),
        ],
      ),
    ];
  }

  async updateOrigin(value: string): Promise<void> {
    this.origin = value;
  }

  async updateToken(value: string): Promise<void> {
    this.token = value;
  }

  override async formDidSubmit(): Promise<void> {
    this.gateway.configure(this.origin, this.token);
    this.token = "";
    this.saved();
  }

  override formDidCancel(): void {
    this.token = "";
  }
}

export class NetworkGatewayControls {
  constructor(
    private readonly gateway: GatewayConnection,
    private readonly onChange: () => void,
    private readonly refresh: () => void,
  ) {}

  section(): ReturnType<typeof Section> {
    return Section(
      { id: "tascabile_network_gateway", header: "Avanzate – Network Gateway (opzionale)" },
      [
        LabelRow("gateway_info", {
          title: "Spento per impostazione predefinita.",
          subtitle: "Serve solo con un tuo Network Gateway configurato.",
        }),
        ToggleRow("gateway_enabled", {
          title: "Abilita Network Gateway",
          subtitle: this.gateway.enabled ? "Modalità Gateway" : "Modalità nativa",
          value: this.gateway.enabled,
          onValueChange: Application.Selector(this as NetworkGatewayControls, "updateEnabled"),
        }),
        NavigationRow("gateway_connection", {
          title: "Configura connessione",
          subtitle: this.gateway.hasToken ? "Token salvato" : "Indirizzo HTTPS e token di accesso",
          form: new NetworkGatewayConnectionForm(this.gateway, this.onChange),
        }),
        ButtonRow("gateway_check", {
          title: "Verifica connessione",
          onSelect: Application.Selector(this as NetworkGatewayControls, "check"),
        }),
        LabelRow("gateway_status", {
          title: "Stato del servizio",
          subtitle: this.gateway.statusLabel,
        }),
        ButtonRow("gateway_clear_cache", {
          title: "Svuota cache locale",
          onSelect: Application.Selector(this as NetworkGatewayControls, "clear"),
        }),
        ButtonRow("gateway_reset", {
          title: "Ripristina impostazioni di rete",
          onSelect: Application.Selector(this as NetworkGatewayControls, "reset"),
        }),
      ],
    );
  }

  async updateEnabled(value: boolean): Promise<void> {
    this.gateway.setEnabled(value);
    this.onChange();
  }

  async check(): Promise<void> {
    await this.gateway.check();
    this.refresh();
  }

  async clear(): Promise<void> {
    this.gateway.clear();
    this.onChange();
  }

  async reset(): Promise<void> {
    this.gateway.reset();
    this.onChange();
  }
}

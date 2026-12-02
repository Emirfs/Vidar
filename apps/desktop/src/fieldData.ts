/** The field as the field pages read it: the workspace's field view, with an empty one until it arrives. */
import {
  DEFAULT_FIELD_SETTINGS,
  DEFAULT_INFRA_SETTINGS,
  type FieldView,
  type Incident,
} from "@vidar/protocol";
import { t } from "./i18n.tsx";
import { useStore } from "./store.tsx";

export const EMPTY_FIELD: FieldView = {
  sites: [],
  boxes: [],
  maintenance: [],
  incidents: [],
  settings: DEFAULT_FIELD_SETTINGS,
  rollouts: [],
  infra: { settings: DEFAULT_INFRA_SETTINGS },
  ops: { workOrders: [], notices: [], stock: [] },
};

export function useField() {
  const { workspace } = useStore();
  const field = workspace?.field ?? EMPTY_FIELD;
  const devices = workspace?.devices.list ?? [];
  const bots = workspace?.bots ?? [];
  const where = (incident: Pick<Incident, "deviceId" | "siteId">) => {
    const box = incident.deviceId ? devices.find((d) => d.id === incident.deviceId)?.label : undefined;
    const site = incident.siteId ? field.sites.find((s) => s.id === incident.siteId)?.name : undefined;
    if (box && site) return t("{box} at {site}", { box, site });
    return box ?? site ?? "";
  };
  return { field, devices, bots, where };
}

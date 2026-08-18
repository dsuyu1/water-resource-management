// Shared map vocabulary: viewport sizes, the layer set, and what each encoding
// mode claims to show.
//
// This lives apart from the map component so the timeline, the header and the
// overview can name a viewport or hold a layer set without pulling Leaflet in
// behind it.

import type { MapMode } from "../../lib/severity";

export type { MapMode };

export type Viewport = "mobile" | "tablet" | "desktop";

export interface MapLayers {
  potable: boolean;
  wastewater: boolean;
  meters: boolean;
  facilities: boolean;
  radar: boolean;
  candidates: boolean;
}

export const DEFAULT_LAYERS: MapLayers = {
  potable: true, wastewater: true, meters: true, facilities: true, radar: false, candidates: false,
};

export const MODE_META: Record<MapMode, { label: string; legend: string; tip: string }> = {
  risk: {
    label: "Risk",
    legend: "Failure Risk",
    tip: "Likelihood × consequence per segment: material, age, diameter and pressure weighed against carried flow and customers served.",
  },
  flow: {
    label: "Flow",
    legend: "Carried Flow",
    tip: "Line weight follows the flow each main carries, so trunk mains out of the plants read heavy and branches taper away.",
  },
  age: {
    label: "Age",
    legend: "Install Year",
    tip: "Installation year per segment. The historic core went in first, so age falls off roughly with distance from downtown.",
  },
  district: {
    label: "Districts",
    legend: "Night-Flow Excess",
    tip: "Pressure zones shaded by the worst night-flow excess any district meter inside them is reporting today.",
  },
  pressure: {
    label: "Pressure",
    legend: "Night Pressure",
    tip: "Measured night pressure by zone. Leak flow rises with pressure, so a zone running well above the minimum service target is losing more through every defect it already has — which is what makes pressure management worth doing.",
  },
};

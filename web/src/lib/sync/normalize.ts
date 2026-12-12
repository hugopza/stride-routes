/** Mapping helpers shared by every activity source. Unknown stays null, never 0. */

/** Plain label so that activities other than a normal run are recognisable in the calendar. */
export const ACTIVITY_LABEL: Record<string, string> = {
  TrailRun: "Trail",
  VirtualRun: "Cinta",
  Ride: "Bicicleta",
  VirtualRide: "Bicicleta estàtica",
  MountainBikeRide: "BTT",
  GravelRide: "Gravel",
  EBikeRide: "Bicicleta elèctrica",
  Walk: "Caminada",
  Hike: "Excursió",
  Swim: "Natació",
  OpenWaterSwim: "Natació en aigües obertes",
  Yoga: "Ioga",
  Pilates: "Pilates",
  Rowing: "Rem",
  Elliptical: "El·líptica",
  Soccer: "Futbol",
  Tennis: "Tennis",
  Padel: "Pàdel",
  AlpineSki: "Esquí",
  RockClimbing: "Escalada",
};

const RUN = new Set(["Run", "TrailRun", "VirtualRun"]);
const GYM = new Set(["WeightTraining", "Crossfit", "Workout", "HighIntensityIntervalTraining"]);

export function sportOf(type: string | null): "run" | "gym" | "other" {
  return type != null && RUN.has(type) ? "run" : type != null && GYM.has(type) ? "gym" : "other";
}

// The schema rejects 0 (a gym session reports 0 m).
export const positive = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && Math.round(v) > 0 ? Math.round(v) : null);
export const heartRate = (v: unknown): number | null => (typeof v === "number" && v >= 25 && v <= 250 ? Math.round(v) : null);

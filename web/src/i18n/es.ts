import type { DeepPartial } from "./index";
import type { Dictionary } from "./ca";

/** Spanish — partial; missing keys fall back to Catalan. */
export const es: DeepPartial<Dictionary> = {
  nav: { today: "Hoy", plan: "Plan", activities: "Actividades", performance: "Rendimiento", more: "Más" },
  checkin: { title: "¿Cómo te encuentras hoy?", pain: "Dolor" },
};

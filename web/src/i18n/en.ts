import type { DeepPartial } from "./index";
import type { Dictionary } from "./ca";

/** English — partial; missing keys fall back to Catalan. */
export const en: DeepPartial<Dictionary> = {
  nav: { today: "Today", plan: "Plan", activities: "Activities", performance: "Performance", more: "More" },
  checkin: { title: "How do you feel today?", pain: "Pain" },
};

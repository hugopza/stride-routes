/**
 * Plan validator. Independent of the generator: it shares no planning code with
 * `training.ts`/`versions.ts` and re-derives every check from the plan items,
 * the availability and the rules. On conflicts it prefers safety and explains why.
 */
import type {
  DayAvailability,
  LocalDate,
  PlanItem,
  PlanVersion,
  RulesConfig,
  Severity,
  TimeWindow,
  ValidationContext,
  ValidationResult,
  Violation,
} from './types';
import { DEFAULT_RULES, RULE_IDS } from './rules';
import { addDays, diffDays, weekdayOf } from './dates';
import { stableStringify } from './hash';
import { loadSeries, rollingCapM, windowM } from './rolling';
import { checkSessionSpike, evaluateRecovery, hasFastWork, suspendedBySafety, testReadiness } from './load';

const HIGH_TYPES: ReadonlySet<string> = new Set(['intervals', 'test', 'race']);
const km = (m: number) => `${(m / 1000).toFixed(1)} km`;

function windowsOf(list: TimeWindow[] | undefined): TimeWindow[] {
  return (list ?? []).filter((w) => w.endMin > w.startMin);
}

function gymWindowsOf(avail: DayAvailability): TimeWindow[] {
  if (!avail.gymOpen) return [];
  const personal = windowsOf(avail.windows);
  if (!avail.gymWindows) return personal;
  const out: TimeWindow[] = [];
  for (const p of personal) {
    for (const g of windowsOf(avail.gymWindows)) {
      const startMin = Math.max(p.startMin, g.startMin);
      const endMin = Math.min(p.endMin, g.endMin);
      if (endMin > startMin) out.push({ startMin, endMin });
    }
  }
  return out;
}

const inside = (w: TimeWindow, list: TimeWindow[]) => list.some((x) => w.startMin >= x.startMin && w.endMin <= x.endMin);

export function validatePlan(
  plan: PlanVersion,
  ctx: ValidationContext,
  rules: RulesConfig = DEFAULT_RULES,
): ValidationResult {
  const T = rules.training;
  const V = rules.validator;
  const today = ctx.today ?? plan.startDate;
  const end = plan.endDate;
  const violations: Violation[] = [];
  const categoryOf = (ruleId: string): Violation['category'] =>
    ruleId.startsWith('SAFE') ? 'safety' : ruleId.startsWith('PREF') ? 'preference' : 'heuristic';
  const add = (ruleId: string, severity: Severity, date: LocalDate | null, items: PlanItem[], message: string, explanation: string) => {
    const locked = items.some((i) => i.locked && i.kind !== 'race');
    violations.push({
      ruleId,
      severity,
      category: categoryOf(ruleId),
      date,
      itemIds: items.map((i) => i.id),
      message,
      explanation: locked && severity === 'error' ? `${explanation} La sessió està bloquejada: no es canvia automàticament, però un bloqueig no pot acceptar una infracció de seguretat. Edita-la, mou-la o desbloqueja-la.` : explanation,
    });
  };

  const future = plan.items.filter((i) => i.date >= today && i.date <= end).sort((a, b) => a.date.localeCompare(b.date));
  // Items suspended by a safety hold are kept for display but are not recommendations.
  const suspended = future.filter((i) => i.blockedBySafety === true);
  const active = future.filter((i) => i.kind !== 'rest' && i.blockedBySafety !== true);
  const byDate = new Map<LocalDate, PlanItem[]>();
  for (const i of active) byDate.set(i.date, [...(byDate.get(i.date) ?? []), i]);
  const on = (date: LocalDate) => byDate.get(date) ?? [];
  const horizon = diffDays(end, today) + 1;
  const isHardRun = (i: PlanItem) => (i.kind === 'run' || i.kind === 'race') && i.isHard;
  const isHardDayItem = (i: PlanItem) => i.isHard || (i.kind === 'strength' && i.legsLoad === 'heavy');
  const startMin = (i: PlanItem) => i.window?.startMin ?? 12 * 60;
  const goal = ctx.goal ?? null;
  const load = ctx.load ?? null;

  // ── structure
  const seen = new Set<string>();
  for (const i of plan.items) {
    if (seen.has(i.id)) add(RULE_IDS.availability, 'error', i.date, [i], 'Identificador de sessió duplicat.', 'Cada sessió ha de tenir un identificador únic dins la versió.');
    seen.add(i.id);
    if (i.weekday !== weekdayOf(i.date)) add(RULE_IDS.availability, 'error', i.date, [i], 'El dia de la setmana no correspon a la data.', 'Incoherència de calendari.');
  }

  // ── SAFE-001 / SAFE-008 safety holds and stop/return paths
  const recovery = evaluateRecovery(ctx.checkIns, today, rules, load ? { runDates: load.runDates, runStarts: load.runStarts } : {});
  const holdRule = recovery.hold.ruleId ?? RULE_IDS.redFlagStop;
  if (recovery.hold.active) {
    for (const i of active) {
      add(holdRule, 'error', i.date, [i], 'Sessió recomanada durant una suspensió de seguretat.', 'Una suspensió de seguretat atura TOT l’exercici, també les sessions suaus, la força, la cursa i les sessions bloquejades, fins que es compleixi la condició d’alta de la mateixa regla. Cap acceptació, bloqueig ni canvi de configuració l’aixeca.');
    }
  } else {
    const inLimits = (d: LocalDate) => recovery.limitsUntil === null || d <= recovery.limitsUntil;
    for (const i of active) {
      if (recovery.noExerciseUntil !== null && i.date <= recovery.noExerciseUntil) {
        add(RULE_IDS.illnessHold, 'error', i.date, [i], 'Exercici el mateix dia d’uns símptomes d’esgotament per calor.', 'Després de símptomes d’esgotament per calor no es torna a fer exercici el mateix dia.');
      } else if ((i.kind === 'run' || i.kind === 'race') && recovery.runningSuspended) {
        add(RULE_IDS.painNoHard, 'error', i.date, [i], 'Cursa planificada amb un criteri d’aturada per dolor actiu.', 'Coixesa, dolor que augmenta corrent, inflor, formigueig, no poder carregar pes o dolor alt aturen la cursa fins que la revisió confirmi que camines sense dolor.');
      } else if (isHardRun(i) && i.kind === 'run' && (recovery.qualityPaused || (recovery.noHardUntil !== null && i.date <= recovery.noHardUntil))) {
        add(RULE_IDS.painNoHard, 'error', i.date, [i], 'Sessió exigent amb dolor, malaltia o recuperació pobra registrats.', 'No es planifiquen sessions exigents ni tests fins que es completi el retorn; es prioritza la seguretat sobre la progressió.');
      } else if (recovery.intensityPaused && i.kind === 'run' && ((i.isHard && i.sessionType !== 'long') || hasFastWork(i))) {
        add(RULE_IDS.painNoHard, 'error', i.date, [i], 'Sessió de ritme amb una molèstia lleu oberta.', 'Amb dolor d’1 a 3 sobre 10 es pot córrer suau, però cap sèrie, ritme ni test fins que diguis que ja no et fa mal.');
      } else if (i.kind === 'race' && suspendedBySafety(recovery, i)) {
        add(RULE_IDS.painNoHard, 'error', i.date, [i], 'Cursa recomanada abans d’acabar el retorn.', 'La cursa torna quan es completa el retorn després del dolor, la malaltia o la calor.');
      } else if (i.kind === 'run' && recovery.maxRunMinutes !== null && inLimits(i.date) && i.durationMin > recovery.maxRunMinutes) {
        add(RULE_IDS.painNoHard, 'error', i.date, [i], 'Rodatge massa llarg per al retorn després de dolor.', `Durant el retorn, els rodatges són suaus i de com a màxim ${recovery.maxRunMinutes} min.`);
      }
    }
  }

  // ── SAFE-101 availability, closed days, durations, overlaps
  for (const i of active) {
    if (i.kind === 'race') continue;
    const avail = ctx.availabilityOverrides?.[i.date] ?? ctx.availability[weekdayOf(i.date)];
    const personal = windowsOf(avail.windows);
    if (personal.length === 0) {
      add(RULE_IDS.availability, 'error', i.date, [i], 'Sessió en un dia sense disponibilitat.', 'No hi ha cap franja disponible aquest dia.');
      continue;
    }
    if (i.kind === 'strength' && !avail.gymOpen) {
      add(RULE_IDS.availability, 'error', i.date, [i], 'Sessió de força amb el gimnàs tancat.', 'El gimnàs està tancat aquest dia.');
      continue;
    }
    if (!i.window) {
      add(RULE_IDS.availability, 'error', i.date, [i], 'Sessió sense franja horària assignada.', 'Cada sessió ha d’encaixar en una franja de disponibilitat.');
      continue;
    }
    if (i.window.endMin - i.window.startMin + 1e-6 < i.durationMin) {
      add(RULE_IDS.availability, 'error', i.date, [i], 'La durada supera la franja assignada.', `Durada ${i.durationMin} min en una franja de ${i.window.endMin - i.window.startMin} min.`);
    }
    const allowed = i.kind === 'strength' ? gymWindowsOf(avail) : personal;
    if (!inside(i.window, allowed)) {
      add(RULE_IDS.availability, 'error', i.date, [i], i.kind === 'strength' ? 'Sessió de força fora de l’horari del gimnàs o de la disponibilitat.' : 'Sessió fora de les franges disponibles.', 'La sessió ha de caber sencera dins d’una franja disponible.');
    }
  }
  for (const [date, items] of byDate) {
    const timed = items.filter((i) => i.window !== null);
    for (let a = 0; a < timed.length; a++) {
      for (let b = a + 1; b < timed.length; b++) {
        const A = (timed[a] as PlanItem).window as TimeWindow;
        const B = (timed[b] as PlanItem).window as TimeWindow;
        if (A.startMin < B.endMin && B.startMin < A.endMin) {
          add(RULE_IDS.availability, 'error', date, [timed[a] as PlanItem, timed[b] as PlanItem], 'Dues sessions se solapen.', 'Les sessions del mateix dia no poden coincidir en el temps.');
        }
      }
    }
  }

  // ── SAFE-004 hard-day spacing
  interface H {
    date: LocalDate;
    startMin: number;
    high: boolean;
    endMin: number;
    item: PlanItem | null;
  }
  const hards: H[] = [];
  const ext = new Map<LocalDate, boolean>();
  for (const d of ctx.externalHardDates ?? []) ext.set(d, false);
  if (load?.lastHardDate) ext.set(load.lastHardDate, ext.get(load.lastHardDate) ?? false);
  if (load?.lastMaxTestDate) ext.set(load.lastMaxTestDate, true);
  for (const [date, high] of ext) hards.push({ date, startMin: 12 * 60, endMin: 12 * 60, high, item: null });
  for (const i of active) {
    if (isHardDayItem(i)) hards.push({ date: i.date, startMin: startMin(i), endMin: startMin(i) + (i.window ? i.durationMin : 0), high: HIGH_TYPES.has(i.sessionType), item: i });
  }
  hards.sort((a, b) => a.date.localeCompare(b.date) || a.startMin - b.startMin);
  for (let x = 0; x < hards.length; x++) {
    for (let y = x + 1; y < hards.length; y++) {
      const A = hards[x] as H;
      const B = hards[y] as H;
      if (!B.item) continue;
      const dd = diffDays(B.date, A.date);
      if (dd > 3) break;
      // end → start
      const hours = dd * 24 + (B.startMin - A.endMin) / 60;
      const need = A.high ? T.spacing.minHoursAfterHighIntensity : T.spacing.minHoursBetweenHard;
      const items = [A.item, B.item].filter((i): i is PlanItem => i !== null);
      if (dd === 0) {
        // part 1: at most one hard/key session per calendar day
        add(RULE_IDS.noConsecutiveHard, A.item ? 'error' : 'warning', B.date, items, 'Dues sessions exigents el mateix dia.', 'Com a màxim una sessió exigent o clau per dia: qualitat, tirada llarga, test, cursa i cames pesades no es combinen el mateix dia.');
        continue;
      }
      // A race cannot be moved: a hard day right before it is reported, not treated as a plan error.
      const sev: Severity = B.item.kind === 'race' ? 'warning' : 'error';
      if (dd === 1) {
        add(RULE_IDS.noConsecutiveHard, sev, B.date, items, 'Dos dies exigents consecutius.', `Hi ha una sessió exigent el ${A.date} i una altra el ${B.date}. Qualitat, test, tirada llarga, cursa i cames pesades no van en dies seguits.`);
      } else if (hours < need) {
        add(RULE_IDS.noConsecutiveHard, sev, B.date, items, 'Poca separació entre sessions exigents.', `Només ${Math.round(hours)} h després de la sessió del ${A.date}; calen com a mínim ${need} h.`);
      }
    }
  }

  // ── SAFE-005 key sessions after heavy legs (end → start)
  const heavy: Array<{ date: LocalDate; endMin: number; item: PlanItem | null }> = [];
  if (load?.lastHeavyLegsDate) heavy.push({ date: load.lastHeavyLegsDate, endMin: 12 * 60, item: null });
  for (const i of active) if (i.kind === 'strength' && i.legsLoad === 'heavy') heavy.push({ date: i.date, endMin: startMin(i) + (i.window ? i.durationMin : 0), item: i });
  for (const i of active) {
    const key = i.sessionType === 'test' || i.kind === 'race';
    if (!key) continue;
    for (const h of heavy) {
      const dd = diffDays(i.date, h.date);
      if (dd < 0 || dd > 4) continue;
      const hours = dd * 24 + (startMin(i) - h.endMin) / 60;
      if (hours < 0) continue;
      const items = h.item ? [h.item, i] : [i];
      if (hours < T.strength.keyAfterHeavyLegsHours) {
        add(RULE_IDS.noTestAfterLegs, i.kind === 'race' ? 'warning' : 'error', i.date, items, 'Sessió clau massa a prop d’una sessió pesada de cames.', `Calen com a mínim ${T.strength.keyAfterHeavyLegsHours} h entre cames pesades (${h.date}) i un test o cursa (ara ${Math.round(hours)} h): la fatiga residual invalida el resultat, que no seria elegible per a prediccions.`);
      }
    }
  }

  // ── SAFE-009 a max test needs a runner who is ready
  if (load) {
    for (const i of active) {
      if (i.sessionType !== 'test') continue;
      const gate = testReadiness(load, ctx.checkIns, i.date, today, rules);
      if (!gate.ok) add(RULE_IDS.testGate, 'error', i.date, [i], 'Test màxim sense estar a punt.', `No es fa un test màxim ara: ${gate.missing.map((m) => m.text).join('; ')}.`);
    }
  }

  // ── SAFE-002 session-distance spike: alert only, against COMPLETED runs (planned never count)
  if (load) {
    let projected: number | null = null;
    for (const i of active) {
      if ((i.kind !== 'run' && i.kind !== 'race') || i.distanceM === null) continue;
      const withinStarter = load.longestRun30d === null && i.kind === 'run' && i.distanceM <= rules.load.starterMaxSessionM + V.distanceToleranceM;
      const alert = withinStarter ? null : checkSessionSpike(i.distanceM, load, rules, { projectedRefM: projected });
      if (alert) {
        add(
          RULE_IDS.sessionSpike,
          'info',
          i.date,
          [i],
          alert.code === 'no_recent_data' ? 'Sense referència recent de distància.' : `Sessió de ${km(i.distanceM)}: ${String(alert.params?.band)} respecte a la més llarga completada.`,
          `${alert.text} L’avís es manté mentre la sessió existeixi i es torna a calcular quan una sessió es completa, se salta o s’escurça.`,
        );
      }
      projected = Math.max(projected ?? 0, i.distanceM);
    }
  }

  // ── SAFE-102 / HEUR-020 race week
  if (goal && goal.raceDate >= today && goal.raceDate <= end) {
    const raceItems = on(goal.raceDate);
    if (!plan.items.some((i) => i.kind === 'race' && i.date === goal.raceDate)) {
      add(RULE_IDS.raceWeekPriority, 'error', goal.raceDate, [], 'Falta la cursa al pla.', 'El dia de cursa ha de constar al pla i té prioritat.');
    }
    const others = raceItems.filter((i) => i.kind !== 'race');
    if (others.length > 0) add(RULE_IDS.raceWeekPriority, 'error', goal.raceDate, others, 'Altres sessions el dia de cursa.', 'El dia de cursa només hi ha la cursa.');
    for (const i of active) {
      const d = diffDays(goal.raceDate, i.date);
      if (d <= 0) continue;
      if (i.kind === 'run' && i.isHard && d <= T.raceWeek.noHardDaysBeforeRace) {
        add(RULE_IDS.raceWeekPriority, 'error', i.date, [i], 'Sessió exigent just abans de la cursa.', `No hi ha sessions exigents en els ${T.raceWeek.noHardDaysBeforeRace} dies previs a la cursa.`);
      }
      if (i.sessionType === 'test' && d <= T.raceWeek.noTestDaysBeforeRace) {
        add(RULE_IDS.taper, 'error', i.date, [i], 'Test dins dels últims dies abans de la cursa.', `Cap test màxim en els ${T.raceWeek.noTestDaysBeforeRace} dies finals de l’afinament.`);
      }
      if (i.kind === 'strength' && d <= T.strength.noStrengthDaysBeforeRace) {
        add(RULE_IDS.raceWeekPriority, 'error', i.date, [i], 'Força just abans de la cursa.', `No hi ha força en els ${T.strength.noStrengthDaysBeforeRace} dies previs a la cursa.`);
      } else if (i.kind === 'strength' && d <= T.strength.noLegsDaysBeforeRace && (i.legsLoad === 'heavy' || i.legsLoad === 'moderate')) {
        add(RULE_IDS.taper, i.legsLoad === 'heavy' ? 'error' : 'warning', i.date, [i], 'Força de cames durant l’afinament final.', `El treball de cames s’atura ${T.strength.noLegsDaysBeforeRace} dies abans de la cursa.`);
      }
    }
  }

  // ── weekly blocks from `today`
  const reference = load ? Math.max(load.usualWeeklyRunDistanceM, T.starterWeeklyM) : null;
  for (let s = 0; s < horizon; s += 7) {
    const len = Math.min(7, horizon - s);
    const from = addDays(today, s);
    const to = addDays(from, len - 1);
    const items = active.filter((i) => i.date >= from && i.date <= to);
    const runs = items.filter((i) => i.kind === 'run');

    // HEUR-010 intensity distribution (informational; needs ≥ 3 runs)
    if (runs.length >= 3) {
      let low = 0;
      let non = 0;
      for (const r of runs) {
        if (r.run) {
          low += r.run.intensityMinutes.low;
          non += r.run.intensityMinutes.moderate + r.run.intensityMinutes.high;
        } else if (r.intensity === 'easy') low += r.durationMin;
        else non += r.durationMin;
      }
      const share = low + non > 0 ? low / (low + non) : 1;
      if (share < V.intensityLowShareMin - 1e-9) {
        add(RULE_IDS.intensityDistribution, 'info', from, runs, `Baixa intensitat al ${Math.round(share * 100)} % del temps de cursa.`, `L’objectiu orientatiu és ~80/15/5 (hipòtesi, no quota) i com a mínim un ${Math.round(V.intensityLowShareMin * 100)} % suau.`);
      }
    }

    // HEUR-011 one main quality per week
    const quality = runs.filter((r) => r.isHard && r.sessionType !== 'long');
    if (quality.length > V.maxQualityPerWeek) {
      add(RULE_IDS.oneQualityPerWeek, 'warning', from, quality, `${quality.length} sessions de qualitat en una setmana.`, `Per defecte es planifica ${V.maxQualityPerWeek} sessió principal de qualitat per setmana.`);
    }

    // HEUR-014 weekly volume note (not a cap)
    const dist = runs.reduce((a, r) => a + (r.distanceM ?? 0), 0);
    if (reference !== null && len === 7 && dist > reference * (1 + V.weeklyNotePct) + V.distanceToleranceM) {
      add(RULE_IDS.weeklyIncrement, 'info', from, runs, `Volum setmanal planificat de ${km(dist)}: més d’un ${Math.round(V.weeklyNotePct * 100)} % per sobre de la mitjana recent.`, `Mitjana recent: ${km(reference)}/setmana. És una nota informativa: no hi ha una regla universal del 10 %.`);
    }

    // HEUR-020 taper volume
    if (goal && reference !== null && len === 7 && diffDays(goal.raceDate, to) >= 0 && diffDays(goal.raceDate, to) <= 1 && dist > reference * 0.6 + V.distanceToleranceM) {
      add(RULE_IDS.taper, 'info', from, runs, 'La setmana de cursa té poc descens de volum.', 'En l’afinament el volum sol baixar un 40–60 % mantenint freqüència i algun estímul de ritme.');
    }

    // PREF-001 template preferences (informational)
    const prefs = ctx.preferences;
    if (prefs && len === 7) {
      const long = runs.find((r) => r.sessionType === 'long');
      if (long && long.weekday !== prefs.longRunWeekday) {
        add(RULE_IDS.longRunWeekday, 'info', long.date, [long], 'Tirada llarga fora del dia preferit.', 'S’ha mogut per disponibilitat o per respectar una regla de seguretat; la preferència cedeix davant la seguretat.');
      }
      const strength = items.filter((i) => i.kind === 'strength');
      if (strength.length < prefs.gymSessionsPerWeek.min) {
        add(RULE_IDS.gymSessions, 'info', from, strength, `${strength.length} sessions de força (preferència: ${prefs.gymSessionsPerWeek.min}–${prefs.gymSessionsPerWeek.max}).`, 'No hi caben més sessions respectant disponibilitat, descans i cursa.');
      }
      for (const [group, target] of Object.entries(prefs.muscleFrequencyTargets ?? {})) {
        const count = strength.filter((i) => i.strength?.muscleGroups.includes(group as never)).length;
        if (typeof target === 'number' && count < target) {
          add(RULE_IDS.muscleFrequency, 'info', from, strength, `Grup muscular "${group}": ${count}/${target} sessions aquesta setmana.`, 'Preferència de freqüència no assolida aquesta setmana.');
        }
      }
    }
  }

  // ── HEUR-018 seven days in a row over the cap. The engine never leaves one: this catches changes by hand.
  if (load?.runByDate) {
    const series = loadSeries(load, plan.items, today);
    for (let d = today; d <= plan.endDate; d = addDays(d, 1)) {
      const inside = plan.items.filter((i) => i.kind === 'run' && i.date >= today && i.date <= d && i.date > addDays(d, -7) && i.blockedBySafety !== true);
      const cap = rollingCapM(series, d, rules);
      if (inside.length === 0 || windowM(series, d) <= cap + rules.validator.distanceToleranceM) continue;
      add(RULE_IDS.rollingLoad, 'warning', d, inside, `Massa quilòmetres en 7 dies: ${km(windowM(series, d))}.`, `Del ${addDays(d, -6)} al ${d} el màxim recomanat és ${km(cap)}: un ${rules.training.rolling.maxPct} % o ${km(rules.training.rolling.minStepM)} més que el millor dels quatre períodes anteriors.`);
      break; // one notice is enough: the windows that follow share the same runs
    }
  }

  // ── HEUR-013 real rest day in every rolling 7 days
  for (let s = 0; s + 6 < horizon; s++) {
    let rest = false;
    for (let k = 0; k < 7; k++) if (on(addDays(today, s + k)).length === 0) rest = true;
    if (!rest) {
      const from = addDays(today, s);
      add(RULE_IDS.realRestDay, 'error', from, [], 'Set dies seguits sense cap dia de descans real.', `Entre el ${from} i el ${addDays(from, 6)} no hi ha cap dia sense sessions. Cal com a mínim un dia de descans real cada 7 dies.`);
      s += 6; // report once per stretch
    }
  }

  // ── HEUR-040 / HEUR-041 strength details
  for (const i of active) {
    if (i.kind !== 'strength' || !i.strength) continue;
    const legsEx = i.strength.exercises.filter((e) => e.muscleGroup === 'legs' && e.rir < T.strength.legMinRir);
    if (legsEx.length > 0) {
      add(RULE_IDS.strengthDosing, 'warning', i.date, [i], 'Exercicis de cames massa a prop de la fallada.', `S’evita la fallada sistemàtica en cames: RIR mínim ${T.strength.legMinRir}.`);
    }
    if (i.legsLoad !== 'none' && i.window) {
      const run = on(i.date).find((x) => x.kind === 'run' && x.window !== null);
      if (run && run.window) {
        if (i.window.startMin < run.window.startMin) {
          add(RULE_IDS.sameDayOrdering, 'info', i.date, [run, i], 'Cames abans de córrer el mateix dia.', 'Quan comparteixen dia, es recomana córrer primer.');
        } else if (i.window.startMin - run.window.endMin < T.strength.sameDayMinGapHours * 60) {
          add(RULE_IDS.sameDayOrdering, 'info', i.date, [run, i], 'Poc marge entre córrer i cames.', `Si la disponibilitat ho permet, deixa ≥ ${T.strength.sameDayMinGapHours} h entre la cursa i la força de cames.`);
        }
      }
    }
  }

  // ── PREF-002 / SAFE-006 versus the previous version
  const prev = ctx.previous ?? null;
  if (prev) {
    const now = new Map(plan.items.map((i) => [i.id, i]));
    for (const p of prev.items) {
      if (p.date < today) {
        const cur = now.get(p.id);
        if (!cur || stableStringify(cur) !== stableStringify(p)) {
          add(RULE_IDS.pastImmutable, 'error', p.date, [p], 'S’ha reescrit una sessió passada.', 'El passat no es reescriu: les versions noves conserven intactes els dies anteriors.');
        }
      } else if (p.locked && p.date <= end && p.kind !== 'race') {
        const cur = now.get(p.id);
        const strip = (i: PlanItem): PlanItem => {
          const { blockedBySafety: _b, ...rest } = i;
          return rest;
        };
        const same = cur !== undefined && stableStringify(strip(cur)) === stableStringify(strip(p));
        if (same && cur.blockedBySafety === true && p.blockedBySafety !== true) {
          add(RULE_IDS.lockedPreserved, 'info', p.date, [p], 'Sessió bloquejada suspesa per seguretat.', 'Un bloqueig mai passa per davant d’una suspensió de seguretat: la sessió es conserva però no es recomana.');
        } else if (!same) {
          if (recovery.hold.active) {
            add(RULE_IDS.lockedPreserved, 'info', p.date, [p], 'Sessió bloquejada retirada per seguretat.', 'Hi ha una suspensió de seguretat activa: la seguretat té prioritat sobre el bloqueig.');
          } else {
            add(RULE_IDS.lockedPreserved, 'error', p.date, [p], 'S’ha modificat una sessió bloquejada.', 'Les sessions bloquejades no es canvien mai automàticament.');
          }
        }
      }
    }
    // SAFE-006: replanning must not add volume to the days both versions cover.
    const overlapEnd = prev.endDate < end ? prev.endDate : end;
    if (overlapEnd >= today) {
      const sum = (items: PlanItem[]) => items.filter((i) => i.kind === 'run' && i.date >= today && i.date <= overlapEnd).reduce((a, i) => a + (i.distanceM ?? 0), 0);
      const before = sum(prev.items);
      const after = sum(plan.items);
      if (after > before * V.maxWeeklyVolumeVsPlanned + V.distanceToleranceM) {
        add(RULE_IDS.noCompensation, 'error', today, [], 'La replanificació afegeix volum als dies ja planificats.', `Abans ${km(before)}, ara ${km(after)}. El volum perdut no es compensa: després de replanificar, el volum ha de ser ≤ l’original.`);
      }
      for (const p of prev.items) {
        if (p.kind !== 'run' || p.date < today || p.date > overlapEnd || p.distanceM === null) continue;
        const cur = now.get(p.id);
        if (cur && !cur.locked && cur.distanceM !== null && cur.distanceM > p.distanceM + V.distanceToleranceM) {
          add(RULE_IDS.noCompensation, 'error', p.date, [cur], 'Una sessió ha crescut en replanificar.', `De ${km(p.distanceM)} a ${km(cur.distanceM)}: els quilòmetres perduts no s’afegeixen a sessions posteriors.`);
        }
      }
    }
  }

  const rank: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
  violations.sort((a, b) => rank[a.severity] - rank[b.severity] || (a.date ?? '').localeCompare(b.date ?? '') || a.ruleId.localeCompare(b.ruleId));
  const errors = violations.filter((v) => v.severity === 'error');
  // Locked sessions under a hold or violating a safety constraint: never "accepted".
  const blocked = new Set<string>(suspended.map((i) => i.id));
  const lockedIds = new Set(plan.items.filter((i) => i.locked && i.kind !== 'race').map((i) => i.id));
  for (const v of errors) {
    if (v.category !== 'safety') continue;
    for (const id of v.itemIds) if (lockedIds.has(id)) blocked.add(id);
  }
  return {
    blockedBySafety: [...blocked].sort(),
    ok: errors.length === 0,
    violations,
    errors,
    warnings: violations.filter((v) => v.severity === 'warning'),
    infos: violations.filter((v) => v.severity === 'info'),
    rulesVersion: rules.version,
  };
}

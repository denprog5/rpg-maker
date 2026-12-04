// Типы для rules.mjs: сборка на TypeScript импортирует те же правила, что исполняет мост в Foundry.
export type Severity = "setback" | "dangerous" | "deadly";
export type CheckSeverity = "easy" | "medium" | "hard" | "very-hard";

export const SEVERITIES: Severity[];
export const CHECK_SEVERITIES: CheckSeverity[];
export function clampLevel(level: number): number;
export function severityNumbers(severity: string | undefined, level: number): { dc: number; attack: number; dice: number; damage: string; average: number };
export function checkDc(severity: string | number | undefined): number;
export function partAverage(formula: string): number;
export function scaleDamage(damage: string | undefined, target: number, fallbackType?: string): string;
export function scaleTrap(trap: { severity?: string; save?: { ability: string; dc: number }; attack?: { bonus: number }; damage?: string }, level: number): {
  save?: { ability: string; dc: number }; attack?: { bonus: number }; damage?: string;
};

export interface HazardPreset {
  name: string; icon: string; color: string; damage?: string; save?: string; status?: string; factor?: number;
  movement?: Record<string, number>; difficult?: boolean; darkness?: number; once?: boolean; fx?: string[]; text?: string;
}
export const HAZARD_PRESETS: Record<string, HazardPreset>;
export const HAZARD_IDS: string[];
export function hazardDamage(preset: string, severity: string | undefined, level: number): { formula: string; type: string; dc: number; save: string | null } | null;

export const EFFECT_TARGETS: Record<string, string[] | null>;
export function inverseSet(target: string, set: string): string | null;
export function effectTarget(effect: Record<string, unknown>): string | null;
export function conditionMet(when: { all?: string[]; any?: string[]; none?: string[] } | undefined, states: Record<string, string>): boolean;
export function partyLevelOf(actors: unknown[], fallback?: number): number;

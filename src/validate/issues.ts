export type Severity = "error" | "warn" | "info";

export interface Issue {
  /** ID правила из «Стандарта карты v1» (G1, P3, …) или служебный код. */
  rule: string;
  severity: Severity;
  message: string;
  level?: string;
  /** Точка на карте в клетках для отметки на превью. */
  at?: [number, number];
}

export class IssueList {
  readonly items: Issue[] = [];
  constructor(private waivers: Record<string, string> = {}) {}

  add(rule: string, severity: Severity, message: string, extra: Partial<Issue> = {}) {
    // Согласованное отклонение снижает ошибку до информации, но не скрывает её.
    const waived = this.waivers[rule];
    const finalSeverity = waived && severity !== "info" ? "info" : severity;
    const text = waived ? `${message} (отклонение согласовано: ${waived})` : message;
    this.items.push({ rule, severity: finalSeverity, message: text, ...extra });
  }

  error(rule: string, message: string, extra?: Partial<Issue>) { this.add(rule, "error", message, extra); }
  warn(rule: string, message: string, extra?: Partial<Issue>) { this.add(rule, "warn", message, extra); }
  info(rule: string, message: string, extra?: Partial<Issue>) { this.add(rule, "info", message, extra); }

  get errors() { return this.items.filter((i) => i.severity === "error"); }
}

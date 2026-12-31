export type AgenticTeacherNote = { profile: string; rule: string; note: string; source?: string; path: string | null; at: number };
export type AgenticTeacherStats = { holds: number; passes: number; notes: number; sentChars: number; keptEvents: number; droppedEvents: number; last: AgenticTeacherNote | null };
export type AgenticTeacherEvent = { kind: string; profiles: string[]; text: string; verdict?: "pass" | "hold" | "note" };
export type AgenticTeacherRuleProgress = { holds: number; passesSinceHold: number; mastered: boolean };
/** Kept in $.store under "progress" and written to <profilesDir>/log/progress.json. */
export type AgenticTeacherProgress = { updatedAt: number; masterAfter: number; profiles: Record<string, Record<string, AgenticTeacherRuleProgress>> };

declare module "claude-code" {
  interface PluginState {
    "agentic-teacher-plugin": {
      stats: AgenticTeacherStats;
      pending: AgenticTeacherNote[];
      buffer: AgenticTeacherEvent[];
      prompts: string[];
      holds: Record<string, number>;
    };
  }
}

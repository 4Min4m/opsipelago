declare module 'virtual:lesson-index' {
  import type { CapstoneMeta } from '../game/capstone';
  import type { LessonMeta } from '../game/types';
  import type { ExamSimMeta } from '../game/examSim';
  const index: LessonMeta[];
  export default index;
  export const capstones: CapstoneMeta[];
  export const examSims: ExamSimMeta[];
}

/** The capstones' and exam simulators' summaries by id (step 185); imported only by the list pages. */
declare module 'virtual:extras-summaries' {
  const summaries: Record<string, string>;
  export default summaries;
  /** The capstones' stage titles, in order. */
  export const stages: Record<string, string[]>;
}

/** Every mission's title in the catalog's order (step 199); imported only by `titles.ts`. */
declare module 'virtual:mission-titles' {
  const titles: string[];
  export default titles;
}

/** The titles of the missions the landing page names, by id (`src/ui/landing/picks.ts`). */
declare module 'virtual:landing-titles' {
  const titles: Record<string, string>;
  export default titles;
}

/** The interview scenarios without their content (step 164); imported only by the Interview page. */
declare module 'virtual:interview-index' {
  import type { InterviewScenarioMeta } from '../game/interviewScenario';
  const scenarios: InterviewScenarioMeta[];
  export default scenarios;
}

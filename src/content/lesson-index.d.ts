declare module 'virtual:lesson-index' {
  import type { CapstoneMeta } from '../game/capstone';
  import type { LessonMeta } from '../game/types';
  import type { ExamSimMeta } from '../game/examSim';
  const index: LessonMeta[];
  export default index;
  export const capstones: CapstoneMeta[];
  export const examSims: ExamSimMeta[];
}

/** The interview scenarios without their content (step 164); imported only by the Interview page. */
declare module 'virtual:interview-index' {
  import type { InterviewScenarioMeta } from '../game/interviewScenario';
  const scenarios: InterviewScenarioMeta[];
  export default scenarios;
}

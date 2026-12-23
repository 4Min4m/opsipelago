/** Badges: pure predicates over progress; earned ones are stored with a timestamp. */
import { isLessonComplete, levelInfo, ProgressState } from './progress';
import { totalReviews } from './review';
import type { RoadmapId } from './roadmaps';
import type { LessonMeta } from './types';

export interface BadgeDef {
  id: string;
  title: string;
  description: string;
  icon: string;
  /** Set for badges tied to one roadmap's lessons; the others can be earned in every roadmap. */
  roadmap?: RoadmapId;
  earned(p: ProgressState, lessons: LessonMeta[]): boolean;
}

const lessonDone = (id: string) => (p: ProgressState, lessons: LessonMeta[]) => {
  const l = lessons.find((x) => x.id === id);
  return !!l && isLessonComplete(p, l);
};

const LINUX = ['linux-basics', 'files-permissions', 'processes', 'text-processing'];

/** A boss is beaten when it fell without the walkthrough (step 200); an assisted one only counts as done. */
export const beaten = (p: ProgressState, id: string): boolean => id in p.missions && !p.missions[id].assisted;

export const BADGES: BadgeDef[] = [
  { id: 'first-mission', title: 'First steps', description: 'Complete your first mission', icon: '🎯', earned: (p) => Object.keys(p.missions).length > 0 },
  {
    id: 'linux-graduate',
    title: 'Linux graduate',
    description: 'Complete every Linux branch',
    icon: '🐧',
    earned: (p, l) => LINUX.every((id) => lessonDone(id)(p, l)),
  },
  { id: 'container-captain', roadmap: 'devops', title: 'Container captain', description: 'Complete Docker Basics', icon: '📦', earned: lessonDone('docker-basics') },
  { id: 'image-smith', roadmap: 'devops', title: 'Image smith', description: 'Complete Images & Dockerfile', icon: '📦', earned: lessonDone('images-dockerfile') },
  { id: 'conductor', roadmap: 'devops', title: 'Conductor', description: 'Complete Docker Compose', icon: '🧩', earned: lessonDone('compose') },
  { id: 'infra-coder', roadmap: 'devops', title: 'Infrastructure coder', description: 'Complete Terraform basics', icon: '🧱', earned: lessonDone('terraform-basics') },
  { id: 'hardened', roadmap: 'devops', title: 'Hardened', description: 'Complete DevSecOps essentials', icon: '🛡️', earned: lessonDone('security') },
  { id: 'pager-hero', roadmap: 'devops', title: 'Pager hero', description: 'Complete Incident Response', icon: '🚨', earned: lessonDone('incident-response') },
  { id: 'crashloop-fixer', roadmap: 'devops', title: 'CrashLoop fixer', description: 'Fix your first crash-looping container', icon: '🔁', earned: (p) => 'crashloop' in p.missions },
  {
    id: 'boss-slayer',
    title: 'Boss slayer',
    description: 'Beat every boss fight',
    icon: '☠️',
    earned: (p, l) => {
      const bosses = l.flatMap((x) => x.missions).filter((m) => m.type === 'boss');
      return bosses.length > 0 && bosses.every((m) => beaten(p, m.id));
    },
  },
  {
    id: 'theory-buff',
    title: 'Theory buff',
    description: 'Complete 10 knowledge checks',
    icon: '📚',
    earned: (p, l) => l.flatMap((x) => x.missions).filter((m) => m.type === 'quiz' && m.id in p.missions).length >= 10,
  },
  { id: 'no-hints-10', title: 'Hint-free', description: 'Complete 10 missions without hints', icon: '🧠', earned: (p) => Object.values(p.missions).filter((m) => m.noHints).length >= 10 },
  { id: 'on-par-5', title: 'Efficient', description: 'Finish 5 missions within par', icon: '⚡', earned: (p) => Object.values(p.missions).filter((m) => m.onPar).length >= 5 },
  { id: 'streak-3', title: 'On a roll', description: 'Reach a 3-day streak', icon: '🔥', earned: (p) => p.streak.best >= 3 },
  { id: 'streak-7', title: 'Week warrior', description: 'Reach a 7-day streak', icon: '📆', earned: (p) => p.streak.best >= 7 },
  { id: 'perfect-lesson', title: 'Flawless', description: 'Finish a lesson without losing a heart', icon: '💯', earned: (p) => p.perfectLessons.length > 0 },
  { id: 'daily-3', title: 'Daily habit', description: 'Complete 3 daily missions', icon: '📅', earned: (p) => p.daily.count >= 3 },
  { id: 'reviewer-5', title: 'Total recall', description: 'Complete 5 recall challenges', icon: '🔄', earned: (p) => totalReviews(p) >= 5 },
  { id: 'interview-pass', title: 'Hired!', description: 'Pass an Interview Mode session', icon: '🎤', earned: (p) => p.interviews.passed > 0 },
  { id: 'certified', title: 'Exam-ready (practice)', description: 'Pass a practice exam', icon: '🎓', earned: (p) => Object.values(p.exams).some((e) => e.passes > 0) },
  { id: 'shipped', title: 'Shipped it', description: 'Finish a capstone project', icon: '🚢', earned: (p) => Object.values(p.capstones).some((c) => !!c.completedAt) },
  { id: 'level-5', title: 'Level 5', description: 'Reach level 5', icon: '⭐', earned: (p) => levelInfo(p.xp).level >= 5 },
];

/** Award any newly earned badges. Returns the updated progress and the new badges. */
export function awardBadges(p: ProgressState, lessons: LessonMeta[], now: Date): { progress: ProgressState; earned: BadgeDef[] } {
  // A badge tied to a roadmap's lessons counts wherever those lessons are part of the course.
  const homes = new Set(lessons.map((l) => l.roadmap ?? 'devops'));
  const earned = BADGES.filter((b) => !(b.id in p.badges) && (!b.roadmap || homes.has(b.roadmap)) && b.earned(p, lessons));
  if (!earned.length) return { progress: p, earned };
  const badges = { ...p.badges };
  for (const b of earned) badges[b.id] = now.toISOString();
  return { progress: { ...p, badges }, earned };
}

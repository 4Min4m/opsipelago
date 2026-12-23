import { lessonsOfRoadmap } from '../src/game/library';
import { findRoadmap, type RoadmapId } from '../src/game/roadmaps';
import type { LessonMeta } from '../src/game/types';
import { expect, keepMoments, lessonIndex, openMission, phoneTab, sh, test } from './fixtures';
import type { Page } from '@playwright/test';

// Step 130b: what a finished mission offers to share, by tier (design 06).
const index = lessonIndex();
const library = [...index.values()].map((l) => ({ ...l, roadmap: l.roadmap as RoadmapId, title: l.id, missions: l.missions.map((id) => ({ id, title: id, type: l.types[id], xp: 0 })) })) as LessonMeta[];
const missionsOf = (ls: LessonMeta[]) => ls.flatMap((l) => l.missions.map((m) => m.id));
/** linux-basics' first mission is two commands; finishing it last completes its lesson. */
const LAST = 'linux-basics';
const lastMissionFirst = index.get(LAST)!.missions[0];
const allBut = (ids: string[]) => ids.filter((id) => id !== lastMissionFirst);

function trackLessons(roadmapId: RoadmapId, trackId: string): LessonMeta[] {
  const r = findRoadmap(roadmapId);
  const all = lessonsOfRoadmap(r, library);
  return r.branches.filter((b) => b.track === trackId).flatMap((b) => (b.lessons ? b.lessons.map((id) => all.find((l) => l.id === id)!) : all.filter((l) => l.roadmap === r.id && l.branch === b.id)));
}

async function playFirstLinuxMission(page: Page) {
  await sh(page, 'cd ~/projects/website');
  await sh(page, 'cat todo.txt');
}

const notifications = (page: Page) => page.getByRole('region', { name: 'Notifications' });
const sheet = (page: Page) => page.getByRole('dialog', { name: /Share/ });

test('the last lesson of a stage: a lesson toast (tier 1) and a stage card offered on the win screen (tier 3) @phone', async ({ page }, info) => {
  const linux = trackLessons('devops', 'linux');
  expect(linux.map((l) => l.id)).toContain(LAST);
  await openMission(page, LAST, 1, { done: allBut(missionsOf(linux)) });
  await playFirstLinuxMission(page);

  const toast = notifications(page).getByRole('status').filter({ hasText: 'Lesson complete' });
  await expect(toast).toBeVisible();
  await expect(toast).toContainText('Finding your way around');
  // A toast without an action leaves by itself; dismiss it so the phone's bottom sheet uncovers the win card.
  if (info.project.name.includes('phone')) await toast.getByRole('button', { name: 'Dismiss' }).click();

  const share = page.getByRole('button', { name: 'Share the “Linux” stage' });
  await expect(share).toBeVisible();
  // Nothing opens by itself.
  await expect(sheet(page)).toHaveCount(0);
  await share.click();
  await expect(sheet(page)).toBeVisible();
  await expect(sheet(page)).toContainText(`I finished “Linux”, a stage of the DevOps Engineer path on Opsipelago: ${linux.length} lessons and ${missionsOf(linux).length} missions in simulated labs. Practice achievement on Opsipelago. Not an official certification.`);
  await expect(sheet(page).getByRole('link', { name: 'Bluesky' })).toHaveAttribute('href', /%2Fachievements%2Fstage/);
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toBeHidden();

  if (info.project.name.includes('phone')) await phoneTab(page, 'Lesson').click();
  await expect(page.locator('.reward-stages')).toContainText('Stage complete: Linux, on the DevOps Engineer path.');
  // Step 201: a finished stage points to real systems to repeat it on.
  const real = page.getByRole('region', { name: 'Try it on a real system' });
  await expect(real.getByRole('link', { name: /Killercoda/ })).toHaveAttribute('href', 'https://killercoda.com/playgrounds');
  await expect(real).toContainText('Independent resources, not affiliated with Opsipelago.');
});

test('the tenth hands-on mission: a toast offers a card, nothing opens by itself (tier 2)', async ({ page }) => {
  // Nine hands-on missions from other lessons (knowledge checks don't count).
  const nine = [...index.values()]
    .filter((l) => l.id !== LAST)
    .flatMap((l) => l.missions.filter((m) => l.types[m] !== 'quiz'))
    .slice(0, 9);
  await openMission(page, LAST, 1, { done: nine });
  await playFirstLinuxMission(page);

  const toast = notifications(page).getByRole('status').filter({ hasText: '10 missions done' });
  await expect(toast).toBeVisible();
  await expect(sheet(page)).toHaveCount(0);
  await toast.getByRole('button', { name: 'Share' }).click();
  await expect(sheet(page)).toBeVisible();
  await expect(sheet(page)).toContainText('I completed 10 hands-on missions in simulated labs on Opsipelago. Practice achievement on Opsipelago. Not an official certification.');
  await expect(toast).toBeHidden();
});

test('the last lesson of a path: a results step with Share and Not now side by side (tier 4) @phone', async ({ page }) => {
  await keepMoments(page);
  const cloud = lessonsOfRoadmap(findRoadmap('cloud'), library);
  await openMission(page, LAST, 1, { done: allBut(missionsOf(cloud)), active: 'cloud' });
  await playFirstLinuxMission(page);

  const step = page.getByRole('dialog', { name: 'Cloud Engineer: path complete' });
  // Level-ups and badges come first; skip them.
  await expect
    .poll(async () => {
      if (await step.isVisible()) return true;
      if (await page.getByRole('alertdialog').count()) await page.keyboard.press('x');
      return false;
    })
    .toBe(true);
  await expect(step).toContainText(`You finished every lesson of the Cloud Engineer path.`);
  await expect(step.getByRole('definition').first()).toHaveText(String(cloud.length));
  const share = step.getByRole('button', { name: 'Share', exact: true });
  const notNow = step.getByRole('button', { name: 'Not now' });
  await expect(notNow).toBeFocused();
  expect(await share.getAttribute('class')).toBe(await notNow.getAttribute('class'));
  // It waits for an answer (no auto-dismiss like a moment).
  await page.waitForTimeout(4500);
  await expect(step).toBeVisible();
  await share.click();
  await expect(step).toBeHidden();
  await expect(sheet(page)).toBeVisible();
  await expect(sheet(page)).toContainText('I finished every lesson of the Cloud Engineer path on Opsipelago');
});

test('a finished project offers its card (tier 3)', async ({ page }) => {
  await page.goto('/projects/landing-zone');
  await page.locator('.xterm').first().waitFor({ state: 'attached', timeout: 60_000 });
  await sh(page, 'pwd');
  // The saved machine, moved past its last stage.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          new Promise<boolean>((resolve) => {
            const req = indexedDB.open('opsipelago', 2);
            req.onsuccess = () => {
              const store = req.result.transaction('capstones', 'readwrite').objectStore('capstones');
              const get = store.get('landing-zone');
              get.onsuccess = () => {
                if (!get.result) return resolve(false);
                store.put({ ...get.result, stage: 5, stagePassed: false }, 'landing-zone').onsuccess = () => resolve(true);
              };
            };
          }),
      ),
    )
    .toBe(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: '✓ Project complete' })).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Share this project' }).click();
  await expect(sheet(page)).toBeVisible();
  await expect(sheet(page)).toContainText('I finished “');
  await expect(sheet(page)).toContainText('a 5-stage project on one simulated machine, on Opsipelago.');
});

/**
 * What the mission screen does with `achievementsAfter` (design 06): tier 1 a toast, tier 2 a toast that offers a
 * card (it never opens the sheet by itself), tier 3 a share button for the win screen, tier 4 a results step (the
 * moments queue). Returns the tier 3 shares and the tier 4 path for the caller to place.
 */
import type { Achievement, PathAchievement } from '../../game/achievements';
import { showToast } from '../components/toasts';
import { missionsShare, trackShare, type CardStats, type ShareItem } from './achievementCards';
import { shareRequests } from './shareRequests';

export interface WinShare {
  label: string;
  /** "Containers" on "DevOps Engineer". */
  stage: string;
  trackId: string;
  path: string;
  item: ShareItem;
}

export function celebrate(list: Achievement[], stats: CardStats): { shares: WinShare[]; path?: PathAchievement } {
  const shares: WinShare[] = [];
  let path: PathAchievement | undefined;
  for (const a of list) {
    if (a.kind === 'lesson') showToast({ variant: 'info', title: 'Lesson complete', body: a.title });
    else if (a.kind === 'missions') {
      const item = missionsShare(a.count, stats);
      showToast({ variant: 'share', title: `${a.count} missions done`, body: 'A card for it is ready if you want one.', action: { label: 'Share', onClick: () => shareRequests.open(item) } });
    } else if (a.kind === 'track') shares.push({ label: `Share the “${a.track}” stage`, stage: a.track, trackId: a.trackId, path: a.roadmapTitle, item: trackShare(a) });
    else path = a;
  }
  return { shares, path };
}

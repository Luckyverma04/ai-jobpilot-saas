// India has no daylight saving, so a fixed offset is exact.
const IST = 330 * 60000;
const DAY = 86400000;

function slot(days: number[], time: string, now: Date, direction: 1 | -1): Date | null {
  const [hours = 0, minutes = 0] = time.split(':').map(Number);
  const local = now.getTime() + IST;
  const midnight = local - (((local % DAY) + DAY) % DAY);
  for (let step = 0; step <= 7; step++) {
    const day = midnight + direction * step * DAY;
    const at = day + (hours * 60 + minutes) * 60000;
    const matches = direction === 1 ? at > local : at <= local;
    if (matches && days.includes(new Date(day).getUTCDay() || 7)) return new Date(at - IST);
  }
  return null;
}
/** The first configured IST weekday and time strictly after `now`. Weekdays are ISO: 1 is Monday. */
export const nextSlot = (days: number[], time: string, now: Date) => slot(days, time, now, 1);
/** The most recent configured slot, at or before `now`. */
export const previousSlot = (days: number[], time: string, now: Date) => slot(days, time, now, -1);

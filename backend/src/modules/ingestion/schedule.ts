// India has no daylight saving, so a fixed offset is exact.
const IST = 330 * 60000;
const DAY = 86400000;

/** The first configured IST weekday and time strictly after `now`. Weekdays are ISO: 1 is Monday. */
export function nextSlot(days: number[], time: string, now: Date): Date | null {
  const [hours = 0, minutes = 0] = time.split(':').map(Number);
  const local = now.getTime() + IST;
  const midnight = local - (((local % DAY) + DAY) % DAY);
  for (let ahead = 0; ahead <= 7; ahead++) {
    const day = midnight + ahead * DAY;
    const at = day + (hours * 60 + minutes) * 60000;
    if (at > local && days.includes(new Date(day).getUTCDay() || 7)) return new Date(at - IST);
  }
  return null;
}

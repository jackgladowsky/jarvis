// Resolve wall-clock recurrences in the named zone, never by adding 24h to UTC.
// Daily times are minute precision. Skip nonexistent times; take the first fold.
export const reviewHours = '08:00–20:00/2h';
export function dailySlot(after, timeZone, wall, {includeRecent=false, lower=0}={}) {
  const review = wall === reviewHours;
  if (!review && !/^([01]\d|2[0-3]):[0-5]\d$/.test(wall)) throw Error('Daily time must be HH:MM');
  const fmt=new Intl.DateTimeFormat('sv-SE',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const start=Math.floor(after/60000)*60000;
  // Start before today so a repeated autumn hour can never be selected twice.
  const seen=new Set(); let recent;
  for(let ms=start-26*3600000;ms<=start+52*3600000;ms+=60000){
    const local=fmt.format(ms); if (!(review ? / (?:08|10|12|14|16|18|20):00$/.test(local) : local.endsWith(wall))) continue;
    const day=local; if(seen.has(day)) continue; seen.add(day);
    if(ms<lower) continue;
    if(ms<=after) { if(includeRecent && after-ms<=3600000) recent=ms; }
    else return recent??ms;
  }
  throw Error('No next daily occurrence');
}

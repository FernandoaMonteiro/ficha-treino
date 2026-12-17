const formatter = new Intl.DateTimeFormat('en-GB', {
  timeZone:'America/Sao_Paulo', calendar:'gregory', numberingSystem:'latn',
  year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit',
  second:'2-digit', hourCycle:'h23',
});

export function accessExpiry(day, now = Date.now()) {
  if (typeof day !== 'string' || !/^[2-9]\d{3}-\d{2}-\d{2}$/.test(day)) return null;
  const date=new Date(day+'T00:00:00Z');
  if (!Number.isFinite(+date) || date.toISOString().slice(0,10)!==day) return null;
  const next=+date+86400000;
  const localTime=instant=>{
    const parts=Object.fromEntries(formatter.formatToParts(instant).map(({type,value})=>[type,Number(value)]));
    return Date.UTC(parts.year,parts.month-1,parts.day,parts.hour,parts.minute,parts.second);
  };
  const candidate=next+(next-localTime(next));
  return candidate>now && localTime(candidate)===next ? new Date(candidate).toISOString() : null;
}

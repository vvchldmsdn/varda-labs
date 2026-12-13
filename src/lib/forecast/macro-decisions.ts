import {
  isDateKey, MacroIssue, observation, parseValue, shiftDay, sortedUnique,
  type MacroObservation,
} from "./macro-catalog.ts";

// dataSeCd=01 selects the Base Rate. The unqualified portal page may mix
// unrelated series into the table (e.g. 2018-04-20).
const BOK_RATES = "https://www.bok.or.kr/portal/singl/baseRate/list.do?dataSeCd=01&menuNo=200643";
const BOK_MEETINGS = "https://www.bok.or.kr/portal/singl/crncyPolicyDrcMtg/listYear.do?mtgSe=A&menuNo=200755&pYear=";
const FED = "https://www.federalreserve.gov/monetarypolicy/";
type Meeting = { date: string; statement: boolean };
type Read = (url: string) => Promise<string>;

function dayKey(year: string, month: string, day: string) {
  const date = [year, month.padStart(2, "0"), day.padStart(2, "0")].join("-");
  if (!isDateKey(date)) throw new MacroIssue("provider_schema");
  return date;
}

function bodyRows(html: string, caption: string) {
  const table = html.split(`<caption>${caption}</caption>`)[1]?.split("</table>")[0];
  const body = table?.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1];
  if (body == null) throw new MacroIssue("provider_schema");
  return [...body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map((match) => match[1]);
}

export async function bokRates(read: Read, from: string, to: string) {
  const changes = sortedUnique(bodyRows(await read(BOK_RATES), "한국은행 기준금리 추이")
    .map((row) => {
      const text = row.replace(/<[^>]+>/g, " ").trim();
      const match = /^(\d{4})\s+(\d{1,2})월\s+(\d{1,2})일\s+([\d.]+)$/.exec(text);
      if (!match) throw new MacroIssue("provider_schema");
      return observation(dayKey(match[1], match[2], match[3]), parseValue(match[4], "%"));
    }));
  // The rate remains in force between published changes. This is explicitly
  // an effective-level series, never a separate daily release or trade.
  const levels: MacroObservation[] = [];
  let i = -1;
  for (let date = from; date <= to; date = shiftDay(date, 1)) {
    while (changes[i + 1]?.date <= date) i++;
    if (i < 0) throw new MacroIssue("missing_rate_baseline");
    levels.push(observation(date, changes[i].value, {
      derivedFrom: "effective_rate_history", lastChangeDate: changes[i].date,
    }));
  }
  return levels;
}

function bokCalendar(html: string, year: string): Meeting[] {
  if (!html.includes(`<option value="${year}" selected`)) throw new MacroIssue("provider_schema");
  return bodyRows(html, "통화정책방향 회의").map((row) => {
    const date = /<th scope="row">\s*(\d{1,2})월\s+(\d{1,2})일/.exec(row);
    const statementCell = row.match(/<td\b[^>]*>([\s\S]*?)<\/td>/)?.[1];
    if (!date || statementCell == null) throw new MacroIssue("provider_schema");
    return {
      date: dayKey(year, date[1], date[2]),
      statement: statementCell.includes("/portal/cmmn/file/fileDown.do?"),
    };
  });
}

function fedCalendar(html: string, year: string): Meeting[] | null {
  const panel = html.split(`>${year} FOMC Meetings</a>`)[1]?.split(/>\d{4} FOMC Meetings<\/a>/)[0];
  if (panel == null) return null;
  const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const meetings: Meeting[] = [];
  for (const row of panel.split("fomc-meeting__month").slice(1)) {
    const month = row.match(/<strong>([^<]+)<\/strong>/)?.[1]?.split("/").at(-1);
    const days = row.match(/fomc-meeting__date[^>]*>([^<]*)<\/div>/)?.[1]?.trim();
    if (!days || !month) throw new MacroIssue("provider_schema");
    if (/notation vote|cancelled/i.test(days)) continue;
    const day = /^(?:\d{1,2}-)?(\d{1,2})\*?(?: \(unscheduled\))?$/.exec(days);
    if (!day) throw new MacroIssue("provider_schema");
    const date = dayKey(year, String(months.indexOf(month.slice(0, 3)) + 1), day[1]);
    const statement = row.match(/\/newsevents\/pressreleases\/monetary(\d{8})[a-z]\.htm"/)?.[1];
    if (statement && statement !== date.replaceAll("-", "")) throw new MacroIssue("provider_schema");
    meetings.push({ date, statement: Boolean(statement) });
  }
  return meetings;
}

function fedArchive(html: string, year: string): Meeting[] {
  const meetings: Meeting[] = [];
  for (const section of html.split(/<h5\b[^>]*>/).slice(1)) {
    const title = section.split("</h5>")[0];
    if (!title.includes(`Meeting - ${year}`) || /cancelled|notation vote/i.test(title)) continue;
    // Historical release dates can differ from the meeting date, e.g. March 2020.
    const match = section.match(/\/newsevents\/(?:pressreleases\/monetary|press\/monetary\/)(\d{4})(\d{2})(\d{2})[a-z]\.htm">Statement<\/a>/);
    if (!match || match[1] !== year) throw new MacroIssue("provider_schema");
    meetings.push({ date: dayKey(year, match[2], match[3]), statement: true });
  }
  return meetings;
}

export async function decisions({
  read, isFed, from, to, asOf, issues, fedRates,
}: {
  read: Read;
  isFed: boolean;
  from: string;
  to: string;
  asOf: string;
  issues: string[];
  fedRates: (from: string, to: string) => Promise<MacroObservation[]>;
}) {
  const current = isFed ? await read(FED + "fomccalendars.htm") : "";
  const meetings: Meeting[] = [];
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
    const year = String(y);
    const calendar = isFed
      ? fedCalendar(current, year)
        ?? (year < asOf.slice(0, 4) ? fedArchive(await read(FED + "fomchistorical" + year + ".htm"), year) : [])
      : bokCalendar(await read(BOK_MEETINGS + year), year);
    if (!calendar.length) issues.push("calendar_unavailable:" + year);
    meetings.push(...calendar.filter((m) => m.date >= from && m.date <= to));
  }

  const rates = new Map<string, MacroObservation>();
  if (meetings.some((m) => m.statement && m.date <= asOf)) {
    const start = shiftDay(from, -1);
    const end = to < asOf ? shiftDay(to, 1) : asOf;
    try {
      const levels = isFed ? await fedRates(start, end) : await bokRates(read, start, end);
      for (const level of levels) rates.set(level.date, level);
    } catch (error) {
      issues.push(error instanceof MacroIssue ? error.message : "provider_unavailable");
    }
  }

  return sortedUnique(meetings.map(({ date, statement }) => {
    if (date > asOf) return observation(date, null, { outcome: "scheduled" });
    const before = rates.get(shiftDay(date, -1));
    const onDay = rates.get(date);
    const next = rates.get(shiftDay(date, 1));
    // Some changes take effect the next day (including Korea 2020-03-16).
    // Do not infer a hold from an incomplete window or an agenda alone.
    if (!statement || before?.value == null || onDay?.value == null || next?.value == null
      || (before.value !== onDay.value && onDay.value !== next.value)) {
      issues.push("unconfirmed_decision:" + date);
      return observation(date, null, { outcome: "unconfirmed", statement });
    }
    const changeBp = (next.value - before.value) * 100;
    return observation(date, next.value, {
      outcome: changeBp === 0 ? "hold" : changeBp > 0 ? "raise" : "cut",
      previousRate: before.value,
      changeBp,
      effectiveDate: changeBp === 0 ? null : onDay.value === next.value ? date : next.date,
      verifiedThrough: next.date,
      derivedFrom: "statement_calendar_and_rate_history",
      ...(isFed ? { lower: next.details.lower, upper: next.details.upper } : {}),
    });
  }));
}

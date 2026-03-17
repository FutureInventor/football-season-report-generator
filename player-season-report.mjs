import { access, readFile } from "node:fs/promises";
import path from "node:path";
import xlsx from "json-as-xlsx";
import { chromium } from "playwright";

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const SEPTEMBER_INDEX = 8;
const JUNE_INDEX = 5;

const TRANSFERMARKT_HEADERS = {
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36",
  accept: "application/json, text/plain, */*",
  referer: "https://www.transfermarkt.com/",
};

const WHOSCORED_HEADERS = {
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36",
  "accept-language": "en-US,en;q=0.9",
};

const WHOSCORED_PROFILE_DIR = path.resolve(
  ".playwright-whoscored-profile"
);
const WHOSCORED_WAIT_TIMEOUT_MS = 120000;

const decodeHtmlEntities = (value) =>
  value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");

const normalizeWhitespace = (value) => value.replace(/\s+/g, " ").trim();

const extractId = (value, label) => {
  const match = String(value || "").match(/\d{1,10}/);

  if (!match) {
    throw new Error(`Nie moge odczytac ${label} z argumentu: ${value}`);
  }

  return match[0];
};

const getCashValue = (value) => {
  if (!value) {
    return undefined;
  }

  const normalizedValue = String(value).toLowerCase();
  const numberMatch = normalizedValue.match(/\d+(?:[.,]\d+)?/);

  if (!numberMatch) {
    return undefined;
  }

  const baseValue = Number(numberMatch[0].replace(",", "."));

  if (normalizedValue.includes("m")) {
    return baseValue * 1000000;
  }

  if (normalizedValue.includes("k")) {
    return baseValue * 1000;
  }

  return baseValue;
};

const roundMarketValue = (value) => {
  if (!Number.isFinite(value)) {
    return undefined;
  }

  const roundingStep = value > 99999 ? 100000 : 10000;
  return Math.round(value / roundingStep) * roundingStep;
};

const parseTransfermarktDate = (value, timestamp) => {
  if (Number.isFinite(timestamp)) {
    return new Date(timestamp);
  }

  const normalizedValue = String(value || "").trim();
  const slashDateMatch = normalizedValue.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);

  if (slashDateMatch) {
    const [, day, month, year] = slashDateMatch;
    return new Date(Number(year), Number(month) - 1, Number(day));
  }

  const year = Number(normalizedValue.match(/\b\d{4}\b/)?.[0]);
  const monthName = normalizedValue.match(/[A-Za-z]{3}/)?.[0];
  const monthIndex = MONTHS.indexOf(monthName);
  const day = Number(normalizedValue.match(/\b(\d{1,2})\b/)?.[1] || 1);

  if (!year || monthIndex < 0) {
    return undefined;
  }

  return new Date(year, monthIndex, day);
};

const fetchJson = async (url, headers) => {
  const response = await fetch(url, { headers });

  if (!response.ok) {
    throw new Error(`Request failed (${response.status}) for ${url}`);
  }

  return response.json();
};

const fetchText = async (url, headers) => {
  const response = await fetch(url, {
    headers,
    redirect: "follow",
  });

  if (!response.ok) {
    const responseText = await response.text();
    const isCloudflareBlock =
      response.status === 403 &&
      /cloudflare|sorry, you have been blocked|attention required/i.test(
        responseText
      );

    if (isCloudflareBlock) {
      throw new Error(
        `WhoScored zablokowal automatyczne pobieranie (Cloudflare 403) dla ${url}`
      );
    }

    throw new Error(`Request failed (${response.status}) for ${url}`);
  }

  return response.text();
};

const sleep = (timeoutMs) =>
  new Promise((resolve) => {
    setTimeout(resolve, timeoutMs);
  });

const isWhoScoredBlocked = (html) =>
  /cloudflare|sorry, you have been blocked|attention required|please enable cookies/i.test(
    html
  );

const launchWhoScoredBrowser = async () => {
  try {
    return await chromium.launchPersistentContext(WHOSCORED_PROFILE_DIR, {
      channel: "msedge",
      headless: false,
      viewport: { width: 1440, height: 960 },
      args: ["--disable-blink-features=AutomationControlled"],
    });
  } catch (error) {
    return chromium.launchPersistentContext(WHOSCORED_PROFILE_DIR, {
      headless: false,
      viewport: { width: 1440, height: 960 },
      args: ["--disable-blink-features=AutomationControlled"],
    });
  }
};

const fetchWhoScoredWithPlaywright = async (pageUrl) => {
  console.log("WhoScored zwrocil blokade dla zwyklego requestu.");
  console.log(
    "Uruchamiam przegladarke Playwright z trwalym profilem. Jesli zobaczysz challenge Cloudflare, przejdz go recznie i zostaw otwarta karte WhoScored."
  );

  const context = await launchWhoScoredBrowser();

  try {
    const page = await context.newPage();

    await page.goto(pageUrl, {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    });

    const deadline = Date.now() + WHOSCORED_WAIT_TIMEOUT_MS;
    let lastHtml = await page.content();

    while (Date.now() < deadline) {
      lastHtml = await page.content();

      if (!isWhoScoredBlocked(lastHtml)) {
        await page.waitForLoadState("domcontentloaded");
        return lastHtml;
      }

      await sleep(3000);
    }

    throw new Error(
      "Playwright otworzyl WhoScored, ale strona pozostaje zablokowana. Sprobuj recznie przejsc challenge Cloudflare w otwartej przegladarce i uruchom skrypt ponownie."
    );
  } finally {
    await context.close();
  }
};

const fileExists = async (filePath) => {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
};

const getTransfermarktData = async (playerId) =>
  fetchJson(
    `https://www.transfermarkt.com/ceapi/marketValueDevelopment/graph/${playerId}`,
    TRANSFERMARKT_HEADERS
  );

const parseTransfermarktRecords = (data) =>
  (data.list || [])
    .map((record) => ({
      label: record.datum_mw,
      date: parseTransfermarktDate(record.datum_mw, record.x),
      value: getCashValue(record.mw),
    }))
    .filter((record) => record.date && Number.isFinite(record.value))
    .sort((firstRecord, secondRecord) => firstRecord.date - secondRecord.date);

const getClosestRecordInMonth = (records, targetDate) => {
  const matchingRecords = records.filter(
    (record) =>
      record.date.getFullYear() === targetDate.getFullYear() &&
      record.date.getMonth() === targetDate.getMonth()
  );

  if (matchingRecords.length === 0) {
    return undefined;
  }

  return matchingRecords.reduce((closestRecord, currentRecord) => {
    const currentDistance = Math.abs(currentRecord.date - targetDate);
    const closestDistance = Math.abs(closestRecord.date - targetDate);
    return currentDistance < closestDistance ? currentRecord : closestRecord;
  });
};

const interpolateValue = (records, year, monthIndex, day = 2) => {
  const targetDate = new Date(year, monthIndex, day);
  const exactMonthRecord = getClosestRecordInMonth(records, targetDate);

  if (exactMonthRecord) {
    return exactMonthRecord.value;
  }

  const previousRecord = [...records]
    .reverse()
    .find((record) => record.date <= targetDate);
  const nextRecord = records.find((record) => record.date >= targetDate);

  if (!previousRecord && nextRecord?.date.getFullYear() === year) {
    return nextRecord.value;
  }

  if (!previousRecord || !nextRecord) {
    return undefined;
  }

  if (previousRecord.date.getTime() === nextRecord.date.getTime()) {
    return previousRecord.value;
  }

  const progress =
    (targetDate.getTime() - previousRecord.date.getTime()) /
    (nextRecord.date.getTime() - previousRecord.date.getTime());

  return roundMarketValue(
    previousRecord.value + (nextRecord.value - previousRecord.value) * progress
  );
};

const buildSeasonRows = (records) => {
  const years = [...new Set(records.map((record) => record.date.getFullYear()))];

  if (years.length < 2) {
    return [];
  }

  const firstYear = Math.min(...years);
  const lastYear = Math.max(...years);
  const seasonRows = [];

  for (let startYear = firstYear; startYear < lastYear; startYear += 1) {
    const septemberValue = interpolateValue(records, startYear, SEPTEMBER_INDEX);
    const juneValue = interpolateValue(records, startYear + 1, JUNE_INDEX);

    if (septemberValue === undefined && juneValue === undefined) {
      continue;
    }

    const change =
      septemberValue !== undefined && juneValue !== undefined
        ? juneValue - septemberValue
        : undefined;

    const changePercent =
      change !== undefined && septemberValue
        ? Number(((change / septemberValue) * 100).toFixed(2))
        : undefined;

    seasonRows.push({
      season: `${startYear}/${startYear + 1}`,
      transfermarktSeptember: septemberValue,
      transfermarktJune: juneValue,
      change,
      changePercent,
    });
  }

  return seasonRows;
};

const getPlayerFullName = (detailsUrl) => {
  const matchedName = detailsUrl.match(/[a-z]+-?[a-z]+/i)?.[0];

  if (!matchedName) {
    return undefined;
  }

  return matchedName
    .split("-")
    .map((word) => word.replace(/^./, word[0].toUpperCase()))
    .join(" ");
};

const stripHtml = (html) =>
  decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  );

const getWhoScoredUrl = (value) => {
  if (!value) {
    return undefined;
  }

  if (/^https?:\/\//i.test(value)) {
    return value;
  }

  const playerId = extractId(value, "WhoScored ID");
  return `https://www.whoscored.com/players/${playerId}`;
};

const getWhoScoredSource = async (value) => {
  if (!value) {
    return undefined;
  }

  if (await fileExists(value)) {
    const html = await readFile(value, "utf8");
    return {
      pageUrl: value,
      html,
      sourceType: "file",
    };
  }

  return {
    pageUrl: getWhoScoredUrl(value),
    html: undefined,
    sourceType: "web",
  };
};

const readField = (text, regex) => normalizeWhitespace(text.match(regex)?.[1] || "");
const parseWhoScoredProfileFromText = (text, pageUrl, sourceType) => {
  const name = readField(text, /Name:\s*(.*?)\s*Current Team:/i);
  const currentTeam = readField(text, /Current Team:\s*(.*?)\s*Shirt Number:/i);
  const shirtNumber = readField(text, /Shirt Number:\s*(.*?)\s*Age:/i);
  const ageText = readField(text, /Age:\s*(.*?)\s*Height:/i);
  const height = readField(text, /Height:\s*(.*?)\s*Nationality:/i);
  const nationality = readField(text, /Nationality:\s*(.*?)\s*Positions:/i);
  const positions = readField(
    text,
    /Positions:\s*(.*?)\s*(?:Summary|Match Statistics|Fixtures|History)/i
  );
  const birthDate = ageText.match(/\((\d{2}-\d{2}-\d{4})\)/)?.[1];

  return {
    pageUrl,
    sourceType,
    name,
    currentTeam,
    shirtNumber,
    ageText,
    height,
    nationality,
    positions,
    birthDate,
  };
};

const parseWhoScoredBirthDate = (value) => {
  const match = String(value || "").match(/(\d{2})-(\d{2})-(\d{4})/);

  if (!match) {
    return undefined;
  }

  const [, day, month, year] = match;
  return new Date(Number(year), Number(month) - 1, Number(day));
};

const getSeasonReferenceDate = (season) => {
  const rangeMatch = String(season || "").match(/^(\d{4})\/(\d{4})$/);

  if (rangeMatch) {
    return new Date(Number(rangeMatch[1]), 8, 1);
  }

  const singleYearMatch = String(season || "").match(/^(\d{4})$/);

  if (singleYearMatch) {
    return new Date(Number(singleYearMatch[1]), 5, 30);
  }

  return undefined;
};

const getAgeAtDate = (birthDate, referenceDate) => {
  if (!birthDate || !referenceDate) {
    return undefined;
  }

  let age = referenceDate.getFullYear() - birthDate.getFullYear();
  const hadBirthday =
    referenceDate.getMonth() > birthDate.getMonth() ||
    (referenceDate.getMonth() === birthDate.getMonth() &&
      referenceDate.getDate() >= birthDate.getDate());

  if (!hadBirthday) {
    age -= 1;
  }

  return age;
};

const parseWhoScoredNumber = (value, allowFloat = false) => {
  const normalizedValue = String(value || "").trim();

  if (!normalizedValue || normalizedValue === "-") {
    return 0;
  }

  const parsedValue = Number(normalizedValue.replace("%", ""));
  return Number.isFinite(parsedValue)
    ? allowFloat
      ? parsedValue
      : Math.trunc(parsedValue)
    : undefined;
};

const parseAppsValue = (value) => {
  const normalizedValue = String(value || "").trim();

  if (!normalizedValue || normalizedValue === "-") {
    return {
      appsStarted: 0,
      appsFromBench: 0,
    };
  }

  const match = normalizedValue.match(/^(\d+)(?:\((\d+)\))?$/);

  if (!match) {
    return {
      appsStarted: undefined,
      appsFromBench: undefined,
    };
  }

  return {
    appsStarted: Number(match[1]),
    appsFromBench: Number(match[2] || 0),
  };
};

const classifyCompetition = (tournament, team, nationality) => {
  const normalizedTournament = String(tournament || "").toUpperCase();
  const normalizedTeam = String(team || "").toLowerCase();
  const normalizedNationality = String(nationality || "").toLowerCase();

  if (["UCL", "UEL", "UECL", "USC"].includes(normalizedTournament)) {
    return "European club competition";
  }

  if (["WC", "UEC", "UNL", "WCQ", "ECQ"].includes(normalizedTournament)) {
    return "National team competition";
  }

  if (normalizedTeam && normalizedNationality && normalizedTeam === normalizedNationality) {
    return "National team competition";
  }

  if (normalizedTournament.endsWith("Q")) {
    return "Qualifier";
  }

  if (normalizedTournament.includes("CUP")) {
    return "Cup";
  }

  return "Domestic competition";
};

const normalizeWhoScoredHistoryRow = (row, profile) => {
  let normalizedRow = [...row];

  if (
    normalizedRow.length >= 16 &&
    normalizedRow[0] === normalizedRow[2] &&
    normalizedRow[1] === normalizedRow[3]
  ) {
    normalizedRow = normalizedRow.slice(2);
  }

  if (normalizedRow.length < 12) {
    return undefined;
  }

  const [
    season,
    team,
    tournament,
    apps,
    mins,
    goals,
    assists,
    yel,
    red,
    spg,
    psPct,
    aerialsWon,
    motm,
    rating,
  ] = normalizedRow;

  const birthDate = parseWhoScoredBirthDate(profile.birthDate);
  const referenceDate = getSeasonReferenceDate(season);
  const { appsStarted, appsFromBench } = parseAppsValue(apps);

  return {
    season,
    team,
    tournament,
    competitionType: classifyCompetition(
      tournament,
      team,
      profile.nationality
    ),
    position: profile.positions,
    nationality: profile.nationality,
    age: getAgeAtDate(birthDate, referenceDate),
    appsStarted,
    appsFromBench,
    minutesPlayed: parseWhoScoredNumber(mins),
    goals: parseWhoScoredNumber(goals),
    assists: parseWhoScoredNumber(assists),
    yellowCards: parseWhoScoredNumber(yel),
    redCards: parseWhoScoredNumber(red),
    spg: parseWhoScoredNumber(spg, true),
    passSuccessPct: parseWhoScoredNumber(psPct, true),
    aerialsWon: parseWhoScoredNumber(aerialsWon, true),
    manOfTheMatch: parseWhoScoredNumber(motm),
    rating: parseWhoScoredNumber(rating, true),
  };
};

const waitForWhoScoredToUnlock = async (page) => {
  const deadline = Date.now() + WHOSCORED_WAIT_TIMEOUT_MS;

  while (Date.now() < deadline) {
    const html = await page.content();

    if (!isWhoScoredBlocked(html)) {
      return;
    }

    await sleep(3000);
  }

  throw new Error(
    "WhoScored pozostaje zablokowany. Przejdz challenge Cloudflare w otwartej przegladarce i uruchom skrypt ponownie."
  );
};

const readWhoScoredHistoryPage = async (pageUrl) => {
  console.log(
    "Uruchamiam Playwright dla WhoScored. Jesli pojawi sie challenge Cloudflare, przejdz go recznie."
  );

  const context = await launchWhoScoredBrowser();

  try {
    const page = context.pages()[0] || (await context.newPage());

    await page.goto(pageUrl, {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    });

    await waitForWhoScoredToUnlock(page);

    const historyHref = await page
      .locator('a[href*="/history/"]')
      .first()
      .getAttribute("href")
      .catch(() => null);

    if (historyHref) {
      const historyUrl = new URL(historyHref, page.url()).toString();
      await page.goto(historyUrl, {
        waitUntil: "domcontentloaded",
        timeout: 60000,
      });
      await waitForWhoScoredToUnlock(page);
    }

    await page.waitForSelector("table#top-player-stats-summary-grid", {
      timeout: 30000,
    });

    return await page.evaluate(() => {
      const table =
        document.querySelector("table#top-player-stats-summary-grid") ||
        Array.from(document.querySelectorAll("table")).find((candidate) => {
          const headerText = Array.from(candidate.querySelectorAll("th"))
            .map((cell) => cell.textContent?.trim())
            .filter(Boolean)
            .join("|");

          return (
            headerText.includes("Tournament") &&
            headerText.includes("Apps") &&
            headerText.includes("Rating")
          );
        });

      return {
        currentUrl: window.location.href,
        bodyText: document.body?.innerText || "",
        historyRows: table
          ? Array.from(table.querySelectorAll("tr"))
              .map((row) =>
                Array.from(row.querySelectorAll("td"))
                  .map((cell) => cell.textContent?.trim())
                  .filter((value) => value)
              )
              .filter((row) => row.length > 0)
          : [],
      };
    });
  } finally {
    await context.close();
  }
};

const getWhoScoredData = async (value) => {
  if (!value) {
    return {
      sourceType: "none",
      profile: undefined,
      rows: [],
      status: "Nie podano argumentu WhoScored.",
    };
  }

  const source = await getWhoScoredSource(value);

  if (source.sourceType === "file") {
    const text = normalizeWhitespace(stripHtml(source.html));
    const profile = parseWhoScoredProfileFromText(
      text,
      source.pageUrl,
      source.sourceType
    );

    return {
      sourceType: source.sourceType,
      profile,
      rows: [],
      status:
        "Wczytano lokalny plik HTML WhoScored, ale sezonowe statystyki sa obecnie obslugiwane tylko przez Playwright z zywej strony.",
    };
  }

  try {
    const whoScoredPage = await readWhoScoredHistoryPage(source.pageUrl);
    const normalizedText = normalizeWhitespace(whoScoredPage.bodyText);
    const profile = parseWhoScoredProfileFromText(
      normalizedText,
      whoScoredPage.currentUrl,
      "playwright"
    );
    const rows = whoScoredPage.historyRows
      .map((row) => normalizeWhoScoredHistoryRow(row, profile))
      .filter(Boolean);

    return {
      sourceType: "playwright",
      profile,
      rows,
      status:
        rows.length > 0
          ? "OK"
          : "Playwright otworzyl WhoScored, ale nie znalazl tabeli historycznej zawodnika.",
    };
  } catch (error) {
    return {
      sourceType: source.sourceType,
      profile: undefined,
      rows: [],
      status: `Nie udalo sie pobrac danych z WhoScored: ${error.message}`,
    };
  }
};

const getSeasonSortValue = (season) => {
  const seasonMatch = String(season || "").match(/^(\d{4})\/(\d{4})$/);

  if (seasonMatch) {
    return Number(seasonMatch[1]);
  }

  const yearMatch = String(season || "").match(/^(\d{4})$/);
  return yearMatch ? Number(yearMatch[1]) : 0;
};

const buildCombinedRows = (transfermarktSeasonRows, whoScoredData) => {
  const transfermarktBySeason = new Map(
    transfermarktSeasonRows.map((row) => [row.season, row])
  );
  const whoScoredBySeason = new Map();

  for (const row of whoScoredData.rows) {
    const groupedRows = whoScoredBySeason.get(row.season) || [];
    groupedRows.push(row);
    whoScoredBySeason.set(row.season, groupedRows);
  }

  const allSeasons = [
    ...new Set([
      ...transfermarktSeasonRows.map((row) => row.season),
      ...whoScoredData.rows.map((row) => row.season),
    ]),
  ].sort((firstSeason, secondSeason) =>
    getSeasonSortValue(secondSeason) - getSeasonSortValue(firstSeason)
  );

  const combinedRows = [];

  for (const season of allSeasons) {
    const transfermarktRow = transfermarktBySeason.get(season);
    const whoScoredRowsForSeason = whoScoredBySeason.get(season) || [];

    if (whoScoredRowsForSeason.length === 0) {
      combinedRows.push({
        season,
        team: "",
        tournament: "",
        competitionType: "",
        position: whoScoredData.profile?.positions || "",
        nationality: whoScoredData.profile?.nationality || "",
        age: "",
        appsStarted: "",
        appsFromBench: "",
        minutesPlayed: "",
        goals: "",
        assists: "",
        yellowCards: "",
        redCards: "",
        spg: "",
        passSuccessPct: "",
        aerialsWon: "",
        manOfTheMatch: "",
        rating: "",
        transfermarktSeptember: transfermarktRow?.transfermarktSeptember,
        transfermarktJune: transfermarktRow?.transfermarktJune,
        change: transfermarktRow?.change,
        changePercent: transfermarktRow?.changePercent,
        status: transfermarktRow
          ? whoScoredData.status
          : "Brak danych dla tego sezonu po obu stronach.",
      });
      continue;
    }

    for (const whoScoredRow of whoScoredRowsForSeason) {
      combinedRows.push({
        season,
        team: whoScoredRow.team,
        tournament: whoScoredRow.tournament,
        competitionType: whoScoredRow.competitionType,
        position: whoScoredRow.position,
        nationality: whoScoredRow.nationality,
        age: whoScoredRow.age,
        appsStarted: whoScoredRow.appsStarted,
        appsFromBench: whoScoredRow.appsFromBench,
        minutesPlayed: whoScoredRow.minutesPlayed,
        goals: whoScoredRow.goals,
        assists: whoScoredRow.assists,
        yellowCards: whoScoredRow.yellowCards,
        redCards: whoScoredRow.redCards,
        spg: whoScoredRow.spg,
        passSuccessPct: whoScoredRow.passSuccessPct,
        aerialsWon: whoScoredRow.aerialsWon,
        manOfTheMatch: whoScoredRow.manOfTheMatch,
        rating: whoScoredRow.rating,
        transfermarktSeptember: transfermarktRow?.transfermarktSeptember,
        transfermarktJune: transfermarktRow?.transfermarktJune,
        change: transfermarktRow?.change,
        changePercent: transfermarktRow?.changePercent,
        status: whoScoredData.status === "OK" ? "" : whoScoredData.status,
      });
    }
  }

  return combinedRows;
};

const buildWorkbook = (playerName, combinedRows, metadata) => [
  {
    sheet: "Combined Seasons",
    columns: [
      { label: "Season", value: "season" },
      { label: "Team", value: "team" },
      { label: "Tournament", value: "tournament" },
      { label: "Competition Type", value: "competitionType" },
      { label: "Position", value: "position" },
      { label: "Nationality", value: "nationality" },
      { label: "Age", value: "age" },
      { label: "Apps Started", value: "appsStarted" },
      { label: "Apps From Bench", value: "appsFromBench" },
      { label: "Minutes Played", value: "minutesPlayed" },
      { label: "Goals", value: "goals" },
      { label: "Assists", value: "assists" },
      { label: "Yellow Cards", value: "yellowCards" },
      { label: "Red Cards", value: "redCards" },
      { label: "SpG", value: "spg" },
      { label: "PS%", value: "passSuccessPct" },
      { label: "Aerials Won", value: "aerialsWon" },
      { label: "MotM", value: "manOfTheMatch" },
      { label: "Rating", value: "rating" },
      { label: "Transfermarkt Sep", value: "transfermarktSeptember" },
      { label: "Transfermarkt Jun", value: "transfermarktJune" },
      { label: "Change", value: "change" },
      { label: "Change %", value: "changePercent" },
      { label: "Status", value: "status" },
    ],
    content:
      combinedRows.length > 0
        ? combinedRows
        : [
            {
              season: "",
              team: "",
              tournament: "",
              competitionType: "",
              position: "",
              nationality: "",
              age: "",
              appsStarted: "",
              appsFromBench: "",
              minutesPlayed: "",
              goals: "",
              assists: "",
              yellowCards: "",
              redCards: "",
              spg: "",
              passSuccessPct: "",
              aerialsWon: "",
              manOfTheMatch: "",
              rating: "",
              transfermarktSeptember: "",
              transfermarktJune: "",
              change: "",
              changePercent: "",
              status: "Brak danych po polaczeniu Transfermarkt i WhoScored.",
            },
          ],
  },
  {
    sheet: "Summary",
    columns: [
      { label: "Player", value: "player" },
      { label: "Rows", value: "combinedRows" },
      { label: "Transfermarkt records", value: "transfermarktRecords" },
      { label: "WhoScored rows", value: "whoScoredRows" },
      { label: "WhoScored source", value: "whoScoredSource" },
      { label: "WhoScored status", value: "whoScoredStatus" },
      { label: "Generated at", value: "generatedAt" },
    ],
    content: [
      {
        player: playerName,
        combinedRows: combinedRows.length,
        transfermarktRecords: metadata.transfermarktRecordCount,
        whoScoredRows: metadata.whoScoredRowCount,
        whoScoredSource: metadata.whoScoredSource,
        whoScoredStatus: metadata.whoScoredStatus,
        generatedAt: new Date().toISOString(),
      },
    ],
  },
];

const createTimestampSuffix = () => {
  const now = new Date();
  const parts = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
    String(now.getHours()).padStart(2, "0"),
    String(now.getMinutes()).padStart(2, "0"),
    String(now.getSeconds()).padStart(2, "0"),
  ];

  return parts.join("");
};

const writeWorkbook = (workbook, settings) => {
  try {
    xlsx(workbook, settings);
    return `${settings.fileName}.xlsx`;
  } catch (error) {
    if (error.code !== "EBUSY" && error.code !== "EPERM") {
      throw error;
    }

    const fallbackSettings = {
      ...settings,
      fileName: `${settings.fileName}-${createTimestampSuffix()}`,
    };

    xlsx(workbook, fallbackSettings);
    return `${fallbackSettings.fileName}.xlsx`;
  }
};

const transfermarktArgument = process.argv[2];
const whoScoredArgument = process.argv[3];

if (!transfermarktArgument) {
  throw new Error(
    "Uzycie: node player-season-report.mjs <transfermarkt-id-lub-url> [whoscored-id-lub-url-lub-sciezka-do-html]"
  );
}

const transfermarktPlayerId = extractId(
  transfermarktArgument,
  "Transfermarkt ID"
);

const transfermarktData = await getTransfermarktData(transfermarktPlayerId);
const transfermarktRecords = parseTransfermarktRecords(transfermarktData);
const seasonRows = buildSeasonRows(transfermarktRecords);
const whoScoredData = await getWhoScoredData(whoScoredArgument);
const combinedRows = buildCombinedRows(seasonRows, whoScoredData);
const playerName =
  getPlayerFullName(transfermarktData.details_url || "") ||
  whoScoredData.profile?.name ||
  `Player-${transfermarktPlayerId}`;

const workbook = buildWorkbook(playerName, combinedRows, {
  transfermarktRecordCount: transfermarktRecords.length,
  whoScoredRowCount: whoScoredData.rows.length,
  whoScoredSource: whoScoredData.sourceType,
  whoScoredStatus: whoScoredData.status,
});

const settings = {
  fileName: `SeasonReport-${playerName.replace(/\s+/g, "")}`,
  extraLength: 3,
  writeMode: "writeFile",
  writeOptions: {},
};

const outputFileName = writeWorkbook(workbook, settings);

console.log(`Transfermarkt records: ${transfermarktRecords.length}`);
console.log(`Transfermarkt seasons: ${seasonRows.length}`);
console.log(`WhoScored rows: ${whoScoredData.rows.length}`);
console.log(`Combined rows: ${combinedRows.length}`);
console.log(`WhoScored status: ${whoScoredData.status}`);
console.log(`Zapisano raport do pliku ${outputFileName}`);
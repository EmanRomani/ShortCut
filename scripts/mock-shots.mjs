// Renders scripts/mock-shots.html in each state to dashboard/mock/shots/{state}.png.
// Run: npm i playwright, then node scripts/mock-shots.mjs (set CHROME to use an existing Chromium binary)
import { chromium } from "playwright";
import { mkdirSync, readFileSync } from "node:fs";

const data = JSON.parse(readFileSync(new URL("../dashboard/mock/events.json", import.meta.url)));
const states = [...new Set(Object.values(data.shots))];
const page = new URL("./mock-shots.html", import.meta.url).href;
const outDir = new URL("../dashboard/mock/shots/", import.meta.url);
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.CHROME });
const tab = await browser.newPage({ viewport: { width: 1280, height: 800 } });
for (const s of states) {
  await tab.goto(`${page}?s=${s}`);
  await tab.screenshot({ path: new URL(`${s}.png`, outDir).pathname });
}
await browser.close();
console.log(`rendered ${states.length} screenshots`);

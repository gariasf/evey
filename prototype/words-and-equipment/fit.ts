// PROTOTYPE (#76, reused by #77): the largest grid type, in whole px, at which a screen's grid fits its frame.
import puppeteer from "puppeteer-core";

export async function openFitter() {
  const browser = await puppeteer.launch({
    executablePath: "/usr/lib/chromium/chromium-headless-shell",
    headless: "shell",
    args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--font-render-hinting=full"],
    defaultViewport: { width: 800, height: 480 },
  });
  const [page] = await browser.pages();
  return {
    async largestFittingPx(screen: string, largestPx = 24) {
      await page.setContent(screen);
      return page.evaluate((startPx) => {
        const wrap = document.querySelector(".grid-wrap") as HTMLElement;
        const table = wrap.querySelector("table") as HTMLElement;
        for (let fontPx = startPx; fontPx >= 8; fontPx--) {
          wrap.style.fontSize = `${fontPx}px`;
          if (table.offsetHeight <= wrap.clientHeight + 1 && table.offsetWidth <= wrap.clientWidth + 1)
            return fontPx;
        }
        return 0;
      }, largestPx);
    },
    close: () => browser.close(),
  };
}

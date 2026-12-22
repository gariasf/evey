import { PNG } from "pngjs";
import puppeteer, { type Page } from "puppeteer-core";

export type Bitmap = { width: number; height: number; bits: Uint8Array };
export type Rectangle = { x: number; y: number; width: number; height: number };
export type TimerSlot = Rectangle & { endsAtUnixSeconds: number };
export type Frame = Bitmap & {
  stops: Rectangle[];
  timerSlots: TimerSlot[];
  dataset: Record<string, string | undefined>;
};
export type Renderer = { render(screen: string): Promise<Frame>; close(): Promise<void> };

export const chromiumPath = "/usr/lib/chromium/chromium-headless-shell";
const frameWidthPixels = 800;
const frameHeightPixels = 480;
const frameTimeoutMs = 2_000;

export function createRenderer({ framesPerBrowser = 500 } = {}): Renderer {
  let page: Page | undefined;
  let framesRendered = 0;
  let queue: Promise<unknown> = Promise.resolve();

  async function launch(): Promise<Page> {
    const browser = await puppeteer.launch({
      executablePath: chromiumPath,
      headless: "shell",
      args: [
        "--no-sandbox",
        "--disable-gpu",
        "--disable-dev-shm-usage",
        "--font-render-hinting=full",
      ],
      defaultViewport: { width: frameWidthPixels, height: frameHeightPixels },
      protocolTimeout: frameTimeoutMs,
    });
    const [blankPage] = await browser.pages();
    return blankPage ?? (await browser.newPage());
  }

  async function discard() {
    const browser = page?.browser();
    page = undefined;
    framesRendered = 0;
    await browser?.close().catch(() => {});
  }

  async function screenshot(screen: string) {
    if (framesRendered >= framesPerBrowser) await discard();
    for (let attempt = 1; ; attempt++) {
      page ??= await launch();
      try {
        await page.setContent(screen, { timeout: frameTimeoutMs });
        const { dataset, stops, timerSlots } = await page.evaluate(() => {
          const rectangleOf = (element: Element) => {
            const { left, top, right, bottom } = element.getBoundingClientRect();
            const x = Math.round(left);
            const y = Math.round(top);
            return { x, y, width: Math.round(right) - x, height: Math.round(bottom) - y };
          };
          return {
            dataset: { ...document.documentElement.dataset },
            stops: [...document.querySelectorAll("[data-stop]")].map(rectangleOf),
            timerSlots: [...document.querySelectorAll<HTMLElement>("[data-timer-slot]")].map(
              (element) => ({
                ...rectangleOf(element),
                endsAtUnixSeconds: Number(element.dataset.timerSlot),
              }),
            ),
          };
        });
        const image = await page.screenshot();
        framesRendered++;
        return { image, dataset, stops, timerSlots };
      } catch (error) {
        if (attempt === 2) throw error;
        await discard();
      }
    }
  }

  return {
    render(screen) {
      const frame = queue.then(async () => {
        const { image, dataset, stops, timerSlots } = await screenshot(screen);
        if (dataset.unfit !== undefined) throw new Error(dataset.unfit);
        return { ...toBitmap(image), stops, timerSlots, dataset };
      });
      queue = frame.catch(() => {});
      return frame;
    },
    async close() {
      await queue;
      await discard();
    },
  };
}

function toBitmap(screenshot: Uint8Array): Bitmap {
  const { data } = PNG.sync.read(Buffer.from(screenshot));
  const bits = new Uint8Array((frameWidthPixels * frameHeightPixels) / 8);
  for (let pixel = 0; pixel < frameWidthPixels * frameHeightPixels; pixel++) {
    const red = data[pixel * 4];
    const green = data[pixel * 4 + 1];
    const blue = data[pixel * 4 + 2];
    if (red === 255 && green === 255 && blue === 255) {
      bits[pixel >> 3] |= 0x80 >> (pixel & 7);
    } else if (red || green || blue) {
      const position = `(${pixel % frameWidthPixels}, ${Math.floor(pixel / frameWidthPixels)})`;
      throw new Error(`pixel ${position} is rgb(${red}, ${green}, ${blue}), not black or white`);
    }
  }
  return { width: frameWidthPixels, height: frameHeightPixels, bits };
}

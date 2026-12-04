import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type { Stroke } from '../src/model';

async function demo(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'まずは3ページのサンプルで試す' }).click();
  await expect(page.getByTestId('pdf-page')).toBeVisible();
  await expect(page.getByText('ページを読み込み中…', { exact: true })).toBeHidden();
}
async function stored(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const r = indexedDB.open('lectern');
      r.onsuccess = () => resolve(r.result);
    });
    const data = await new Promise<any[]>((resolve) => {
      const r = db.transaction('projects').objectStore('projects').getAll();
      r.onsuccess = () => resolve(r.result);
    });
    db.close();
    return data;
  });
}
async function pointer(
  page: Page,
  type: string,
  id: number,
  pointerType: string,
  x: number,
  y: number,
  extra = {},
) {
  await page.getByTestId('stage').dispatchEvent(type, {
    pointerId: id,
    pointerType,
    clientX: x,
    clientY: y,
    button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
    pressure: type === 'pointerup' ? 0 : 0.65,
    width: 8,
    height: 8,
    isPrimary: true,
    ...extra,
  });
}
async function nativeTouch(
  page: Page,
  type: string,
  points: {
    identifier: number;
    clientX: number;
    clientY: number;
    touchType?: string;
    force?: number;
    radiusX?: number;
    radiusY?: number;
  }[],
  changed = points,
) {
  await page.getByTestId('stage').evaluate(
    (el, args) => {
      const e = new Event(args.type, { bubbles: true, cancelable: true });
      Object.defineProperties(e, {
        touches: { value: args.points },
        changedTouches: { value: args.changed },
        targetTouches: { value: args.points },
      });
      el.dispatchEvent(e);
    },
    { type, points, changed },
  );
}
async function mockYoutube(
  page: Page,
  {
    failApi,
    stallFirstPlayer = false,
    blockAutoplay = false,
  }: { failApi?: () => boolean; stallFirstPlayer?: boolean; blockAutoplay?: boolean } = {},
) {
  await page.route('https://www.youtube-nocookie.com/embed/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Mock video</title>' }),
  );
  await page.route('https://www.youtube.com/iframe_api', (route) => {
    if (failApi?.()) return route.abort();
    return route.fulfill({
      contentType: 'application/javascript',
      body: `
        let instance = 0;
        window.YT = { Player: class {
          constructor(el, options) {
            this.options = options;
            this.muted = false;
            this.time = options.playerVars?.start ?? 0;
            this.volume = 100;
            this.state = -1;
            this.calls = [];
            this.iframe = el;
            if (!(el instanceof HTMLIFrameElement)) {
              this.iframe = document.createElement('iframe');
              this.iframe.src = 'about:blank';
              el.replaceWith(this.iframe);
            }
            this.iframe.dataset.mockInstance = String(++instance);
            this.iframe.dataset.mockControls = String(options.playerVars?.controls);
            if (!(${stallFirstPlayer} && instance === 1)) {
              setTimeout(() => options.events.onReady({ target: this }), 20);
            }
            this.iframe.addEventListener('mock-error', () => options.events.onError({ data: 150 }));
            this.iframe.addEventListener('mock-ended', () => this.changeState(0));
            this.iframe.addEventListener('mock-playing', () => this.changeState(1));
            this.iframe.addEventListener('mock-progress', ({ detail }) => {
              this.time = detail.time;
              this.volume = detail.volume ?? this.volume;
            });
            this.iframe.addEventListener('mock-read-time', ({ detail }) => { detail.time = this.time; });
          }
          record(action) {
            this.calls.push(action);
            this.iframe.dataset.mockCalls = JSON.stringify(this.calls);
          }
          changeState(state) {
            this.state = state;
            setTimeout(() => this.options.events.onStateChange({ data: state, target: this }), 0);
          }
          mute() { this.muted = true; this.record('mute'); }
          unMute() { this.muted = false; this.record('unmute'); }
          isMuted() { return this.muted; }
          getCurrentTime() { return this.time; }
          getDuration() { return 20; }
          getVolume() { return this.volume; }
          getPlayerState() { return this.state; }
          setVolume(volume) { this.volume = volume; this.record(['volume', volume]); }
          seekTo(seconds, allowSeekAhead) { this.time = seconds; this.record(['seek', seconds, allowSeekAhead]); }
          playVideo() {
            this.record(this.muted ? 'play:muted' : 'play:audible');
            if (${blockAutoplay} && this.state === -1) {
              this.options.events.onAutoplayBlocked({ target: this });
            } else {
              this.changeState(1);
            }
          }
          pauseVideo() { this.record('pause'); this.changeState(2); }
          loadVideoById({ videoId, startSeconds }) {
            this.time = startSeconds;
            this.record(['load', videoId, startSeconds]);
            this.changeState(1);
          }
          cueVideoById({ videoId, startSeconds }) {
            this.time = startSeconds;
            this.record(['cue', videoId, startSeconds]);
            this.changeState(5);
          }
          getIframe() { return this.iframe; }
          destroy() { this.iframe.remove(); }
        } };
        window.onYouTubeIframeAPIReady();
      `,
    });
  });
}

test('finger writing accepts broad contacts and yields to native pinch on a phone-sized viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await demo(page);
  await page.getByRole('button', { name: '移動', exact: true }).click();
  await page.getByLabel('入力設定', { exact: true }).click();
  await page.getByRole('checkbox', { name: '指でも筆記する', exact: true }).check();
  await page.getByLabel('入力設定', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'ペン', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.evaluate(() => {
    HTMLElement.prototype.setPointerCapture = function () {};
  });
  let r = (await page.getByTestId('pdf-page').boundingBox())!;
  const x = r.x + r.width * 0.25,
    y = r.y + r.height * 0.4;
  await pointer(page, 'pointerdown', 1, 'touch', x, y, { width: 60, height: 54, pressure: 1 });
  // An implicit capture lost by the child page must not cancel the stage's capture.
  await page
    .getByTestId('pdf-page')
    .dispatchEvent('lostpointercapture', { pointerId: 1, pointerType: 'touch', bubbles: true });
  for (let i = 1; i <= 8; i++)
    await pointer(page, 'pointermove', 1, 'touch', x + i * 5, y + Math.sin(i) * 4, {
      width: 60,
      height: 54,
      pressure: i / 8,
    });
  await pointer(page, 'pointerup', 1, 'touch', x + 40, y, { width: 60, height: 54 });
  await expect.poll(async () => (await stored(page))[0].pages[0].strokes.length).toBe(1);
  const stroke = (await stored(page))[0].pages[0].strokes[0];
  expect(stroke.points.length).toBeGreaterThan(5);
  expect(stroke.points.every((pt: any) => pt.p === 0.5)).toBe(true);
  r = (await page.getByTestId('pdf-page').boundingBox())!;
  const cx = r.x + r.width / 2,
    cy = r.y + r.height / 2;
  const a = { identifier: 11, clientX: cx - 25, clientY: cy, radiusX: 30, radiusY: 27 },
    b = { identifier: 12, clientX: cx + 25, clientY: cy, radiusX: 30, radiusY: 27 };
  await pointer(page, 'pointerdown', 11, 'touch', a.clientX, a.clientY, { width: 60, height: 54 });
  await nativeTouch(page, 'touchstart', [a]);
  await pointer(page, 'pointerdown', 12, 'touch', b.clientX, b.clientY, { width: 60, height: 54 });
  await nativeTouch(page, 'touchstart', [a, b]);
  const am = { ...a, clientX: cx - 60 },
    bm = { ...b, clientX: cx + 60 };
  await pointer(page, 'pointermove', 11, 'touch', am.clientX, am.clientY, {
    width: 60,
    height: 54,
  });
  await pointer(page, 'pointermove', 12, 'touch', bm.clientX, bm.clientY, {
    width: 60,
    height: 54,
  });
  await nativeTouch(page, 'touchmove', [am, bm]);
  await expect
    .poll(async () => (await page.getByTestId('pdf-page').boundingBox())!.width / r.width)
    .toBeGreaterThan(2);
  await pointer(page, 'pointerup', 11, 'touch', am.clientX, am.clientY);
  await nativeTouch(page, 'touchend', [bm], [am]);
  await pointer(page, 'pointerup', 12, 'touch', bm.clientX, bm.clientY);
  await nativeTouch(page, 'touchend', [], [bm]);
  await expect(page.getByRole('button', { name: 'ペン', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect((await stored(page))[0].pages[0].strokes).toHaveLength(1);
  // Safari's Touch Events must also pinch when no secondary PointerEvent is delivered.
  await page.getByLabel('表示倍率').selectOption('1');
  await nativeTouch(page, 'touchstart', [a, b]);
  await nativeTouch(page, 'touchmove', [am, bm]);
  await nativeTouch(page, 'touchend', [], [am, bm]);
  await expect
    .poll(async () => Number(await page.getByLabel('表示倍率').inputValue()))
    .toBeGreaterThan(2);
  const before = await page.getByTestId('pdf-page').evaluate((el) => el.style.transform);
  await nativeTouch(page, 'touchstart', [am, bm]);
  await nativeTouch(page, 'touchmove', [
    { ...am, clientX: am.clientX + 25, clientY: am.clientY + 20 },
    { ...bm, clientX: bm.clientX + 25, clientY: bm.clientY + 20 },
  ]);
  await nativeTouch(page, 'touchend', [], [am, bm]);
  await expect
    .poll(() => page.getByTestId('pdf-page').evaluate((el) => el.style.transform))
    .not.toBe(before);
  expect((await stored(page))[0].pages[0].strokes).toHaveLength(1);
});

test('laser mode follows the finger ink setting without blocking finger navigation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await demo(page);
  await page.evaluate(() => {
    HTMLElement.prototype.setPointerCapture = function () {};
  });
  const settings = page.getByLabel('入力設定', { exact: true });
  const fingerInk = page.getByRole('checkbox', { name: '指でも筆記する', exact: true });
  await settings.click();
  await expect(fingerInk).not.toBeChecked();
  await settings.click();
  const laser = page.getByRole('button', { name: 'レーザー', exact: true });
  await laser.click();

  const paper = page.getByTestId('pdf-page');
  const r = (await paper.boundingBox())!;
  const x = r.x + r.width / 2;
  const y = r.y + r.height / 2;
  const laserAt = (clientX: number, clientY: number) =>
    page.locator('.laser-canvas').evaluate(
      async (canvas: HTMLCanvasElement, position) => {
        // Wait for the laser animation to paint before checking a negative assertion.
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const box = canvas.getBoundingClientRect();
        const cx = Math.floor(((position.clientX - box.x) * canvas.width) / box.width);
        const cy = Math.floor(((position.clientY - box.y) * canvas.height) / box.height);
        const pixels = canvas.getContext('2d')!.getImageData(cx - 2, cy - 2, 5, 5).data;
        return pixels.some((value, i) => i % 4 === 3 && value > 0);
      },
      { clientX, clientY },
    );

  const scrollStart = { identifier: 30, clientX: x, clientY: y };
  const scrollEnd = { ...scrollStart, clientY: y - 100 };
  await nativeTouch(page, 'touchstart', [scrollStart]);
  await nativeTouch(page, 'touchmove', [scrollEnd]);
  await expect.poll(async () => (await paper.boundingBox())!.y).toBeLessThan(r.y - 90);
  expect(await laserAt(x, y - 100)).toBe(false);
  await nativeTouch(page, 'touchend', [], [scrollEnd]);

  await page.getByLabel('ページ表示').selectOption('single');
  const pageNumber = page.getByLabel('ページ番号');
  const start = { identifier: 31, clientX: x + 60, clientY: y };
  const end = { ...start, clientX: x - 60 };
  await pointer(page, 'pointerdown', start.identifier, 'touch', start.clientX, y);
  await nativeTouch(page, 'touchstart', [start]);
  await pointer(page, 'pointermove', end.identifier, 'touch', end.clientX, y);
  await nativeTouch(page, 'touchmove', [end]);
  expect(await laserAt(end.clientX, y)).toBe(false);
  await pointer(page, 'pointerup', end.identifier, 'touch', end.clientX, y);
  await nativeTouch(page, 'touchend', [], [end]);
  await expect(pageNumber).toHaveValue('2');

  const backStart = { ...end, identifier: 32 };
  const backEnd = { ...start, identifier: 32 };
  await nativeTouch(page, 'touchstart', [backStart]);
  await nativeTouch(page, 'touchmove', [backEnd]);
  await nativeTouch(page, 'touchend', [], [backEnd]);
  await expect(pageNumber).toHaveValue('1');

  const hover = (clientX: number, clientY: number) =>
    pointer(page, 'pointermove', 33, 'pen', clientX, clientY, {
      button: -1,
      buttons: 0,
      pressure: 0,
    });
  await hover(x - 60, y - 60);
  expect(await laserAt(x - 60, y - 60)).toBe(false);
  await pointer(page, 'pointerdown', 33, 'pen', x, y - 60);
  await pointer(page, 'pointermove', 33, 'pen', x + 40, y - 60, { pressure: 0 });
  await expect.poll(() => laserAt(x + 40, y - 60)).toBe(true);
  await pointer(page, 'pointerup', 33, 'pen', x + 40, y - 60);
  expect(await laserAt(x + 40, y - 60)).toBe(false);
  await hover(x + 100, y - 60);
  expect(await laserAt(x + 100, y - 60)).toBe(false);

  const stylus = { identifier: 34, clientX: x, clientY: y - 25, touchType: 'stylus' };
  const stylusEnd = { ...stylus, clientX: x + 40 };
  await nativeTouch(page, 'touchstart', [stylus]);
  await nativeTouch(page, 'touchmove', [stylusEnd]);
  await expect.poll(() => laserAt(stylusEnd.clientX, stylusEnd.clientY)).toBe(true);
  await nativeTouch(page, 'touchend', [], [stylusEnd]);
  expect(await laserAt(stylusEnd.clientX, stylusEnd.clientY)).toBe(false);

  await page.mouse.move(x, y + 60);
  await page.mouse.down();
  await page.mouse.move(x + 40, y + 60, { steps: 4 });
  await expect.poll(() => laserAt(x + 40, y + 60)).toBe(true);
  await page.mouse.up();
  // The mouse trail outlasts the preceding Pencil contact's palm-rejection window.
  await expect.poll(() => laserAt(x + 40, y + 60)).toBe(false);

  await settings.click();
  await fingerInk.check();
  await settings.click();
  const fingerStart = { ...start, identifier: 35 };
  const fingerEnd = { ...end, identifier: 35 };
  await pointer(page, 'pointerdown', fingerStart.identifier, 'touch', fingerStart.clientX, y);
  await nativeTouch(page, 'touchstart', [fingerStart]);
  await pointer(page, 'pointermove', fingerEnd.identifier, 'touch', fingerEnd.clientX, y);
  await nativeTouch(page, 'touchmove', [fingerEnd]);
  await expect.poll(() => laserAt(fingerEnd.clientX, y)).toBe(true);
  await pointer(page, 'pointerup', fingerEnd.identifier, 'touch', fingerEnd.clientX, y);
  await nativeTouch(page, 'touchend', [], [fingerEnd]);
  await expect(pageNumber).toHaveValue('1');
  await expect(laser).toHaveAttribute('aria-pressed', 'true');
  expect(
    (await stored(page))[0].pages.every((sheet: { strokes: unknown[] }) => !sheet.strokes.length),
  ).toBe(true);
});

test('real broad-finger touch events can draw and pinch with finger ink enabled', async ({
  browser,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    'Real gesture injection uses CDP; WebKit native Touch Events are tested separately.',
  );
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await demo(page);
  await page.getByLabel('入力設定', { exact: true }).click();
  await page.getByRole('checkbox', { name: '指でも筆記する', exact: true }).check();
  await page.getByLabel('入力設定', { exact: true }).click();
  const session = await context.newCDPSession(page),
    r = (await page.getByTestId('pdf-page').boundingBox())!,
    x = r.x + r.width * 0.25,
    y = r.y + r.height * 0.4;
  const touch = async (
    type: 'touchStart' | 'touchMove' | 'touchEnd',
    points: { x: number; y: number; id: number }[],
  ) =>
    session.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map((p) => ({ ...p, radiusX: 30, radiusY: 27, force: 1 })),
    });
  await touch('touchStart', [{ x, y, id: 1 }]);
  for (let i = 1; i <= 10; i++)
    await touch('touchMove', [{ x: x + i * 4, y: y + Math.sin(i) * 3, id: 1 }]);
  await touch('touchEnd', []);
  await expect.poll(async () => (await stored(page))[0].pages[0].strokes.length).toBe(1);
  expect((await stored(page))[0].pages[0].strokes[0].points.every((pt: any) => pt.p === 0.5)).toBe(
    true,
  );
  const cx = r.x + r.width / 2,
    cy = r.y + r.height / 2;
  await touch('touchStart', [
    { x: cx - 25, y: cy, id: 2 },
    { x: cx + 25, y: cy, id: 3 },
  ]);
  await touch('touchMove', [
    { x: cx - 60, y: cy, id: 2 },
    { x: cx + 60, y: cy, id: 3 },
  ]);
  await touch('touchEnd', []);
  await expect
    .poll(async () => Number(await page.getByLabel('表示倍率').inputValue()))
    .toBeGreaterThan(2);
  expect((await stored(page))[0].pages[0].strokes).toHaveLength(1);
  await context.close();
});

test('Pencil writes in hand mode, a resting palm stays blocked, and two-finger tap switches eraser', async ({
  page,
}) => {
  await demo(page);
  await page.getByLabel('ページ表示').selectOption('single');
  // Synthetic events test routing on both engines; real pointer capture is covered by CDP tests.
  await page.evaluate(() => {
    HTMLElement.prototype.setPointerCapture = function () {};
  });
  await page.getByRole('button', { name: '移動', exact: true }).click();
  let r = (await page.getByTestId('pdf-page').boundingBox())!;
  const x = r.x + r.width * 0.3,
    y = r.y + r.height * 0.45;
  await pointer(page, 'pointerdown', 1, 'pen', x, y);
  await pointer(page, 'pointermove', 1, 'pen', x + 40, y + 15);
  await pointer(page, 'pointerup', 1, 'pen', x + 40, y + 15);
  await expect.poll(async () => (await stored(page))[0].pages[0].strokes.length).toBe(1);
  await expect(page.getByRole('button', { name: '移動', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.waitForTimeout(400);
  await page.getByLabel('表示倍率').selectOption('2');
  r = (await page.getByTestId('pdf-page').boundingBox())!;
  const a = r.x + r.width * 0.45,
    b = r.y + r.height * 0.5;
  const original = await page.getByTestId('pdf-page').evaluate((el) => el.style.transform);
  await pointer(page, 'pointerdown', 2, 'touch', a, b);
  await pointer(page, 'pointermove', 2, 'touch', a, b + 40);
  await expect
    .poll(() => page.getByTestId('pdf-page').evaluate((el) => el.style.transform))
    .not.toBe(original);
  await pointer(page, 'pointerdown', 3, 'pen', a, b);
  await expect
    .poll(() => page.getByTestId('pdf-page').evaluate((el) => el.style.transform))
    .toBe(original);
  await pointer(page, 'pointermove', 2, 'touch', a - 180, b + 40);
  await pointer(page, 'pointermove', 3, 'pen', a + 20, b + 10);
  await pointer(page, 'pointerup', 3, 'pen', a + 20, b + 10);
  await page.waitForTimeout(400);
  await pointer(page, 'pointermove', 2, 'touch', a - 200, b + 40);
  await pointer(page, 'pointerup', 2, 'touch', a - 200, b + 40);
  await expect(page.getByLabel('ページ番号')).toHaveValue('1');
  await expect.poll(async () => (await stored(page))[0].pages[0].strokes.length).toBe(2);
  await pointer(page, 'pointerdown', 4, 'touch', a, b, { width: 100, height: 90 });
  await pointer(page, 'pointermove', 4, 'touch', a - 150, b, { width: 100, height: 90 });
  await pointer(page, 'pointerup', 4, 'touch', a - 150, b, { width: 100, height: 90 });
  await expect(page.getByLabel('ページ番号')).toHaveValue('1');
  for (let i = 0; i < 2; i++) {
    await pointer(page, 'pointerdown', 5, 'touch', a - 30, b);
    await pointer(page, 'pointerdown', 6, 'touch', a + 30, b);
    await pointer(page, 'pointerup', 5, 'touch', a - 30, b);
    await pointer(page, 'pointerup', 6, 'touch', a + 30, b);
    await expect(
      page.getByRole('button', { name: i ? 'ペン' : '消しゴム', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
  }
  // A newly placed finger can swipe immediately after lifting Pencil; only held contacts stay blocked.
  await pointer(page, 'pointerdown', 7, 'pen', a, b);
  await pointer(page, 'pointerup', 7, 'pen', a, b);
  await pointer(page, 'pointerdown', 8, 'touch', a + 40, b);
  await pointer(page, 'pointermove', 8, 'touch', a - 80, b);
  await pointer(page, 'pointerup', 8, 'touch', a - 80, b);
  await expect(page.getByLabel('ページ番号')).toHaveValue('2');
});

test.describe('Pencil contact samples', () => {
  test.use({ viewport: { width: 1024, height: 768 }, deviceScaleFactor: 2 });

  test('keeps a fine Pencil hook connected to its endpoint after lift', async ({ page }) => {
    await demo(page);
    await page.getByLabel('ペンの太さ', { exact: true }).selectOption('1');
    await page.getByLabel('表示倍率').selectOption('10');
    const pdf = (await page.getByTestId('pdf-page').boundingBox())!;
    const viewport = (await page.getByTestId('stage').boundingBox())!;
    const scale = pdf.width / (await stored(page))[0].pages[0].width;
    const origin = { x: viewport.x + viewport.width / 2, y: viewport.y + viewport.height / 2 };
    const tip = (x: number, y: number) => ({
      identifier: 43,
      touchType: 'stylus',
      force: 0.5,
      clientX: origin.x + x * scale,
      clientY: origin.y + y * scale,
    });
    await nativeTouch(page, 'touchstart', [tip(0, 0)]);
    for (let x = 0.5; x <= 12; x += 0.5) await nativeTouch(page, 'touchmove', [tip(x, 0)]);
    for (const y of [0.5, 1, 1.5]) await nativeTouch(page, 'touchmove', [tip(12, y)]);
    await nativeTouch(page, 'touchend', [], [tip(12, 6)]);

    const coverage = () =>
      page.getByTestId('ink-canvas').evaluate(
        (c: HTMLCanvasElement, at) => {
          const r = c.getBoundingClientRect();
          const ctx = c.getContext('2d')!;
          return [
            [11.5, 0],
            [12, 0.5],
            [12, 1.5],
            [12, 3],
          ].map(([x, y]) => {
            const px = Math.floor(((at.x + x * at.scale - r.x) * c.width) / r.width);
            const py = Math.floor(((at.y + y * at.scale - r.y) * c.height) / r.height);
            return ctx.getImageData(px, py, 1, 1).data[3] > 100;
          });
        },
        { ...origin, scale },
      );
    await expect.poll(coverage).toEqual([true, true, true, false]);
    await expect.poll(async () => (await stored(page))[0].pages[0].strokes.length).toBe(1);
  });

  test('claims Pencil taps on the writing surface and leaves finger and video taps available', async ({
    page,
  }) => {
    await demo(page);
    await page.getByRole('button', { name: 'YouTube挿入' }).click();
    await page.getByLabel('YouTube URL').fill('https://youtu.be/M7lc1UVf-VE');
    await page.getByRole('button', { name: 'このページに追加' }).click();
    const stage = page.getByTestId('stage');
    const tryTaps = () =>
      stage.evaluate((el) => {
        const paper = el.querySelector('[data-testid=pdf-page]')!;
        const video = el.querySelector('.video-box button')!;
        const rect = paper.getBoundingClientRect();
        const tap = (target: Element, touchType: string) => {
          const contact = {
            identifier: 17,
            touchType,
            target,
            clientX: rect.left + rect.width / 3,
            clientY: rect.top + rect.height / 3,
          };
          return ['touchstart', 'touchend'].map((type) => {
            const event = new Event(type, { bubbles: true, cancelable: true });
            Object.defineProperties(event, {
              changedTouches: { value: [contact] },
              touches: { value: type === 'touchend' ? [] : [contact] },
            });
            target.dispatchEvent(event);
            return event.defaultPrevented;
          });
        };
        return [tap(paper, 'stylus'), tap(paper, 'direct'), tap(video, 'stylus')];
      });
    await expect(page.getByTestId('video-box')).toBeVisible();
    expect(await tryTaps()).toEqual([
      [true, true],
      [false, false],
      [false, false],
    ]);
    await page.getByRole('button', { name: 'レーザー', exact: true }).click();
    expect(await tryTaps()).toEqual([
      [false, false],
      [false, false],
      [false, false],
    ]);
  });

  test('exports Pencil events and committed samples only for the recorded interval', async ({
    page,
  }) => {
    await demo(page);
    const stage = page.getByTestId('stage');
    await stage.evaluate(() => {
      HTMLElement.prototype.setPointerCapture = () => {};
    });
    const paper = (await page.getByTestId('pdf-page').boundingBox())!;
    const x = paper.x + paper.width / 2;
    const y = paper.y + paper.height / 2;
    await pointer(page, 'pointerdown', 41, 'pen', x, y);
    await pointer(page, 'pointermove', 41, 'pen', x + 4, y);
    await pointer(page, 'pointerup', 41, 'pen', x + 4, y);
    await page.getByLabel('入力設定', { exact: true }).click();
    await page.getByRole('button', { name: 'Pencil入力を記録', exact: true }).click();
    await stage.evaluate(
      (el, { x, y }) => {
        const finger = (type: string) =>
          document.body.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              pointerType: 'touch',
              pointerId: 47,
              clientX: x,
              clientY: y,
            }),
          );
        const pen = (type: string, dx: number) =>
          el.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              pointerType: 'pen',
              pointerId: 42,
              clientX: x + dx,
              clientY: y,
              button: 0,
              buttons: type === 'pointerdown' ? 1 : 0,
            }),
          );
        const touch = (type: string, dx: number, touchType = 'stylus', identifier = 42) => {
          const event = new Event(type, { bubbles: true });
          const contact = {
            identifier,
            clientX: x + dx,
            clientY: y,
            touchType,
            force: 0,
          };
          Object.defineProperties(event, {
            changedTouches: { value: [contact] },
            touches: { value: type === 'touchstart' ? [contact] : [] },
          });
          el.dispatchEvent(event);
        };
        finger('pointerdown');
        finger('pointerup');
        touch('touchstart', 0, 'direct', 48);
        touch('touchend', 0, 'direct', 48);
        pen('pointerdown', 0);
        touch('touchstart', 0);
        touch('touchend', 6);
        pen('pointerup', 35);
      },
      { x, y: y + 30 },
    );
    await page.getByLabel('入力設定', { exact: true }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '記録を終了して書き出す', exact: true }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe('lectern-pencil-diagnostics.json');
    const report = JSON.parse(await readFile(await file.path(), 'utf8'));
    expect(report.omitted).toBe(0);
    expect(report.events).toMatchObject([
      { type: 'pointerdown', id: 47, pointerType: 'touch', inStage: false },
      { type: 'pointerup', id: 47, pointerType: 'touch', inStage: false },
      { type: 'touchstart', id: 48, touchType: 'direct', inStage: true },
      { type: 'touchend', id: 48, touchType: 'direct', inStage: true },
      { type: 'pointerdown', id: 42, pointerType: 'pen', inStage: true, dx: 0, dy: 0 },
      { type: 'touchstart', id: 42, touchType: 'stylus', inStage: true, dx: 0, dy: 0 },
      { type: 'touchend', id: 42, touchType: 'stylus', inStage: true, dx: 6, dy: 0 },
      { type: 'pointerup', id: 42, pointerType: 'pen', inStage: true, dx: 35, dy: 0 },
      {
        type: 'strokeFinished',
        pointerId: 42,
        touchId: 42,
        pointCount: 2,
        recoveredEndpoint: true,
        dx: 6,
        dy: 0,
      },
    ]);
    for (const event of report.events.slice(0, 4)) expect(event).not.toHaveProperty('dx');
  });

  test('keeps tiny initial Pencil movements off the draft and preserves them when lifted', async ({
    page,
  }) => {
    await demo(page);
    const paper = (await page.getByTestId('pdf-page').boundingBox())!;
    const x = Math.round(paper.x + paper.width / 2);
    const y = Math.round(paper.y + paper.height / 2);
    const tip = (identifier: number, dx: number) => ({
      identifier,
      clientX: x + dx,
      clientY: y,
      touchType: 'stylus',
      force: 0.02,
    });
    const alpha = (layer: string, dx = 0) =>
      page.locator(layer).evaluate(
        async (canvas: HTMLCanvasElement, at) => {
          await new Promise(requestAnimationFrame);
          await new Promise(requestAnimationFrame);
          const box = canvas.getBoundingClientRect();
          const px = Math.floor(((at.x - box.left) * canvas.width) / box.width);
          const py = Math.floor(((at.y - box.top) * canvas.height) / box.height);
          const data = canvas.getContext('2d')!.getImageData(px - 2, py - 2, 5, 5).data;
          return Math.max(...data.filter((_, i) => i % 4 === 3));
        },
        { x: x + dx, y },
      );
    await nativeTouch(page, 'touchstart', [tip(51, 0)]);
    await nativeTouch(page, 'touchmove', [tip(51, 1.25)]);
    expect(await alpha('.ink-draft-canvas')).toBe(0);
    await nativeTouch(page, 'touchend', [], [tip(51, 40)]);
    await expect.poll(() => alpha('.ink-canvas')).toBeGreaterThan(0);
    expect(await alpha('.ink-canvas', 10)).toBe(0);
    await nativeTouch(page, 'touchstart', [tip(52, 20)]);
    await nativeTouch(page, 'touchmove', [tip(52, 25)]);
    await expect.poll(() => alpha('.ink-draft-canvas', 22)).toBeGreaterThan(0);
    await nativeTouch(page, 'touchend', [], [tip(52, 25)]);
  });

  test('uses finger-classified moves only for a matching native stylus contact and stops at release', async ({
    page,
  }) => {
    await demo(page);
    const stage = page.getByTestId('stage');
    await stage.evaluate(() => {
      HTMLElement.prototype.setPointerCapture = () => {};
    });
    const paper = (await page.getByTestId('pdf-page').boundingBox())!;
    const x = Math.round(paper.x + paper.width / 2);
    const y = Math.round(paper.y + paper.height / 2);
    const stylus = (dx: number) => ({
      identifier: 50,
      clientX: x + dx,
      clientY: y,
      touchType: 'stylus',
      force: 0,
    });
    await pointer(page, 'pointerdown', 50, 'touch', x, y);
    await nativeTouch(page, 'touchstart', [stylus(0)]);
    for (const dx of [3, 7, 10])
      await pointer(page, 'pointermove', 50, 'touch', x + dx, y, { buttons: 1, pressure: 0 });
    await pointer(page, 'pointerup', 50, 'touch', x + 45, y + 20);
    await pointer(page, 'pointermove', 50, 'touch', x + 52, y + 30);
    await nativeTouch(page, 'touchend', [], [stylus(51)]);
    await pointer(page, 'pointerdown', 51, 'touch', x, y);
    await pointer(page, 'pointermove', 51, 'touch', x + 3, y);
    await pointer(page, 'pointerup', 51, 'touch', x + 3, y);
    await expect
      .poll(async () => {
        const pg = (await stored(page))[0]?.pages[0];
        return pg?.strokes.map((s: { points: { x: number; y: number }[] }) =>
          s.points.map((p) => [
            Math.round(paper.x + (p.x * paper.width) / pg.width - x),
            Math.round(paper.y + (p.y * paper.height) / pg.height - y),
          ]),
        );
      })
      .toEqual([
        [
          [0, 0],
          [3, 0],
          [7, 0],
          [10, 0],
        ],
      ]);
  });

  test('holds the initial dot and recovers short Pencil marks from nearby native endpoints', async ({
    page,
  }) => {
    await demo(page);
    const stage = page.getByTestId('stage');
    const info = await stage.evaluate(async (el) => {
      HTMLElement.prototype.setPointerCapture = () => {};
      const paper = el.querySelector('[data-testid=pdf-page]')!.getBoundingClientRect();
      const x = Math.round(paper.left + paper.width * 0.25);
      const y = Math.round(paper.top + paper.height * 0.38);
      const visibleInitialInk: number[] = [];
      const draft = el.querySelector<HTMLCanvasElement>('.ink-draft-canvas')!;
      const frame = () => new Promise(requestAnimationFrame);
      const draftPixel = () => {
        const box = draft.getBoundingClientRect();
        const px = Math.floor(((x - box.x) * draft.width) / box.width);
        const py = Math.floor(((y - box.y) * draft.height) / box.height);
        const rgba = draft.getContext('2d')!.getImageData(px - 2, py - 2, 5, 5).data;
        return Math.max(...rgba.filter((_, i) => i % 4 === 3));
      };
      const strokes = [
        { move: 0.4, end: 6 },
        { nativeOnly: true, end: 7 },
        { end: 0.4 },
        { end: 30 },
        { end: 8, cancel: true },
        { move: 4, end: 11 },
        { skipTouchStart: true, end: 8 },
        { end: 8, duration: 180 },
        { pointerOnly: true, end: 8 },
      ];
      for (const [i, stroke] of strokes.entries()) {
        const id = 43 + i;
        const at = performance.now();
        const base = x + i * 20;
        const duration = stroke.duration ?? 15;
        const send = (event: Event, time: number) => {
          Object.defineProperty(event, 'timeStamp', { value: at + time });
          el.dispatchEvent(event);
        };
        const touch = (type: string, dx: number, time: number, touchType?: string) => {
          const event = new Event(type, { bubbles: true });
          Object.defineProperty(event, 'changedTouches', {
            value: [{ identifier: id, clientX: base + dx, clientY: y, force: 0, touchType }],
          });
          send(event, time);
        };
        const pointer = (type: string, dx: number, time: number) => {
          const down = type === 'pointerdown';
          send(
            new PointerEvent(type, {
              bubbles: true,
              pointerId: id,
              pointerType: 'pen',
              isPrimary: true,
              button: 0,
              buttons: down ? 1 : 0,
              pressure: down ? 0.02 : 0,
              clientX: base + dx,
              clientY: y,
            }),
            time,
          );
        };
        if (!stroke.nativeOnly) pointer('pointerdown', 0, 0);
        if (!stroke.skipTouchStart && !stroke.pointerOnly) touch('touchstart', 0, 0, 'stylus');
        if (i === 0) {
          await frame();
          await frame();
          visibleInitialInk.push(draftPixel());
        }
        if (stroke.move) touch('touchmove', stroke.move, 5);
        if (i === 0) {
          await frame();
          await frame();
          visibleInitialInk.push(draftPixel());
        }
        if (!stroke.nativeOnly)
          pointer(stroke.cancel ? 'pointercancel' : 'pointerup', 50, duration);
        if (!stroke.pointerOnly)
          touch(stroke.cancel ? 'touchcancel' : 'touchend', stroke.end, duration, 'stylus');
      }
      return { x, y, paper: paper.toJSON(), visibleInitialInk };
    });
    expect(info.visibleInitialInk).toEqual([0, 0]);
    await expect
      .poll(async () => {
        const pg = (await stored(page))[0]?.pages[0];
        return pg?.strokes.map((stroke: { points: { x: number; y: number }[] }, i: number) =>
          stroke.points.map((p) => [
            Math.round(info.paper.x + (p.x * info.paper.width) / pg.width - info.x - i * 20),
            Math.round(info.paper.y + (p.y * info.paper.height) / pg.height - info.y),
          ]),
        );
      })
      .toEqual([
        [
          [0, 0],
          [6, 0],
        ],
        [
          [0, 0],
          [7, 0],
        ],
        [[0, 0]],
        [[0, 0]],
        [[0, 0]],
        [
          [0, 0],
          [4, 0],
        ],
        [
          [0, 0],
          [8, 0],
        ],
        [[0, 0]],
        [[0, 0]],
      ]);
  });

  test('retains successive brief Pencil contacts and confirmed movement at lift-off', async ({
    page,
  }) => {
    await demo(page);
    const stage = page.getByTestId('stage');
    const origin = await stage.evaluate((el) => {
      HTMLElement.prototype.setPointerCapture = () => {};
      const paper = el.querySelector('[data-testid=pdf-page]')!.getBoundingClientRect();
      const x = Math.round(paper.left + paper.width * 0.25);
      const y = Math.round(paper.top + paper.height * 0.35);
      for (let i = 0; i < 6; i++) {
        const id = 43 + i;
        const base = x + i * 24;
        const now = performance.now();
        const pointer = (type: string, dx: number, dt: number, buttons = 1, dy = 0) => {
          const event = new PointerEvent(type, {
            bubbles: true,
            pointerId: id,
            pointerType: 'pen',
            isPrimary: true,
            button: 0,
            buttons,
            pressure: buttons ? 0.015 : 0,
            clientX: base + dx,
            clientY: y + dy,
          });
          Object.defineProperty(event, 'timeStamp', { value: now + dt });
          return event;
        };
        const touch = (type: string, dx: number, dy = 0) => {
          const event = new Event(type, { bubbles: true });
          const elapsed = type === 'touchstart' ? 0 : type === 'touchmove' ? 2 : 8;
          Object.defineProperty(event, 'timeStamp', { value: now + elapsed });
          const contact = {
            identifier: id,
            touchType: 'stylus',
            clientX: base + dx,
            clientY: y + dy,
            force: 0,
          };
          Object.defineProperty(event, 'changedTouches', { value: [contact] });
          el.dispatchEvent(event);
        };
        const release = () => {
          const up = pointer('pointerup', 18, 8, 0, 13);
          Object.defineProperty(up, 'getCoalescedEvents', {
            value: () => [
              pointer('pointermove', 31, -1), // stale, from before this contact
              pointer('pointermove', 2, 2),
              pointer('pointermove', 7, 5),
              pointer('pointermove', 17, 7, 0, 11), // hover
              pointer('pointerup', 20, 8, 1, 15), // release, even with flags
            ],
          });
          el.dispatchEvent(up);
        };
        if (i === 0 || i === 1) {
          // A complete native-only stroke and a native-only tap.
          touch('touchstart', 0);
          if (i === 0) touch('touchmove', 6);
          touch('touchend', 20, 13);
        } else if (i === 2 || i === 3) {
          if (i === 2) touch('touchstart', 0);
          el.dispatchEvent(pointer('pointerdown', 0, 0));
          if (i === 3) touch('touchstart', 0);
          touch('touchmove', 2);
          if (i === 3) touch('touchend', 20, 13);
          release();
          if (i === 2) touch('touchend', 20, 13);
          el.dispatchEvent(pointer('lostpointercapture', 20, 9, 0));
        } else {
          el.dispatchEvent(pointer('pointerdown', 0, 0));
          // If the release was lost entirely, the next pen contact still preserves the mark.
          if (i === 5) release();
        }
      }
      return { x, y, paper: paper.toJSON() };
    });
    await expect
      .poll(async () => {
        const pg = (await stored(page))[0]?.pages[0];
        return pg?.strokes.map((s: { points: { x: number; y: number }[] }, i: number) =>
          s.points.map((p) => [
            Math.round(origin.paper.x + (p.x * origin.paper.width) / pg.width - origin.x - i * 24),
            Math.round(origin.paper.y + (p.y * origin.paper.height) / pg.height - origin.y),
          ]),
        );
      })
      .toEqual([
        [
          [0, 0],
          [6, 0],
        ],
        [[0, 0]],
        [
          [0, 0],
          [2, 0],
          [7, 0],
        ],
        [
          [0, 0],
          [2, 0],
          [7, 0],
        ],
        [[0, 0]],
        [
          [0, 0],
          [2, 0],
          [7, 0],
        ],
      ]);
  });

  test('batches quick strokes into one IndexedDB write after Pencil rests', async ({ page }) => {
    await demo(page);
    await expect(page.getByText('保存済み', { exact: true })).toBeVisible();
    const stage = page.getByTestId('stage');
    const position = await stage.evaluate((el) => {
      HTMLElement.prototype.setPointerCapture = () => {};
      const put = IDBObjectStore.prototype.put;
      const writes: number[] = [];
      Object.assign(window, { pencilSaveWrites: writes });
      IDBObjectStore.prototype.put = function (value, key) {
        if (this.name === 'projects') writes.push(value.pages[0].strokes.length);
        return put.call(this, value, key);
      };
      const r = el.querySelector('[data-testid=pdf-page]')!.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    for (let i = 0; i < 3; i++) {
      await pointer(page, 'pointerdown', 43, 'pen', position.x, position.y + i * 10);
      await pointer(page, 'pointerup', 43, 'pen', position.x, position.y + i * 10);
    }
    await pointer(page, 'pointerdown', 43, 'pen', position.x, position.y + 30);
    await page.waitForTimeout(500);
    const writes = () => page.evaluate(() => Reflect.get(window, 'pencilSaveWrites'));
    expect(await writes()).toEqual([]);
    await pointer(page, 'pointerup', 43, 'pen', position.x, position.y + 30);
    await expect(page.getByText('保存済み', { exact: true })).toBeVisible();
    expect(await writes()).toEqual([4]);
  });

  test('fast short marks survive batching, render, and save without lift-off lines', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      if (!localStorage.getItem('lectern.input'))
        localStorage.setItem('lectern.input', JSON.stringify({ penKind: 'brush' }));
    });
    await demo(page);
    const penKind = page.getByLabel('ペンの種類', { exact: true });
    await expect(penKind).toHaveValue('standard');
    await expect(penKind.locator('option')).toHaveText([
      '標準ペン',
      'ボールペン',
      '万年筆',
      '鉛筆',
      '筆ペン',
    ]);
    await page.getByLabel('ペンの太さ', { exact: true }).selectOption('4');
    await page.getByLabel('入力設定', { exact: true }).click();
    await page.getByLabel('Pencilの筆圧で線の太さを変える').check();
    await page.getByLabel('入力設定', { exact: true }).click();
    const stage = page.getByTestId('stage');
    const paper = (await page.getByTestId('pdf-page').boundingBox())!;
    const kinds = ['standard', 'ballpoint', 'fountain', 'pencil', 'brush'];
    const x = Math.round(paper.x + paper.width * 0.28);
    const y = Math.round(paper.y + paper.height * 0.35);
    for (const [row, kind] of kinds.entries()) {
      await penKind.selectOption(kind);
      await stage.evaluate(
        (el, position) => {
          HTMLElement.prototype.setPointerCapture = () => {};
          for (let col = 0; col < 4; col++) {
            const x = position.x + col * 24;
            const send = (type: string, dx: number, dy: number, contact: boolean) =>
              el.dispatchEvent(
                new PointerEvent(type, {
                  bubbles: true,
                  pointerType: 'pen',
                  pointerId: 43,
                  isPrimary: true,
                  clientX: x + dx,
                  clientY: position.y + dy,
                  button: 0,
                  buttons: contact ? 1 : 0,
                  pressure: contact ? 0.04 : 0,
                }),
              );
            send('pointerdown', 0, 0, true);
            if (col < 3) for (const dx of [2, 4, 6]) send('pointermove', dx, 0, true);
            send('pointermove', 10, 10, false);
            send('pointerup', 12, 16, false);
          }
        },
        { x, y: y + row * 28 },
      );
    }
    const expected = kinds.flatMap((kind) =>
      [4, 4, 4, 1].map((count) => [kind === 'standard' ? undefined : kind, count]),
    );
    const savedMarks = async () => {
      const project = (await stored(page))[0];
      const strokes = project?.pages[0].strokes as
        { penKind?: string; points: unknown[] }[] | undefined;
      return strokes?.map((s) => [s.penKind, s.points.length]);
    };
    await expect.poll(savedMarks).toEqual(expected);
    const sampleInk = () =>
      page.getByTestId('ink-canvas').evaluate(
        (canvas: HTMLCanvasElement, position) => {
          const ctx = canvas.getContext('2d')!;
          const r = canvas.getBoundingClientRect();
          const peak = (x: number, y: number) => {
            const px = Math.round(((x - r.left) * canvas.width) / r.width);
            const py = Math.round(((y - r.top) * canvas.height) / r.height);
            const rgba = ctx.getImageData(px - 1, py - 1, 3, 3).data;
            return Math.max(...rgba.filter((_, i) => i % 4 === 3));
          };
          const marks: number[] = [];
          const afterLift: number[] = [];
          for (let row = 0; row < position.rows; row++) {
            for (let col = 0; col < 4; col++) {
              const x = position.x + col * 24;
              const y = position.y + row * 28;
              marks.push(peak(x + (col < 3 ? 3 : 0), y));
              afterLift.push(peak(x + 10, y + 10));
            }
          }
          return { marks: Math.min(...marks), afterLift: Math.max(...afterLift) };
        },
        { x, y, rows: kinds.length },
      );
    const checkInk = async () => {
      await expect.poll(async () => (await sampleInk()).marks).toBeGreaterThan(40);
      expect((await sampleInk()).afterLift).toBe(0);
    };
    await checkInk();
    await page.getByRole('button', { name: '元に戻す', exact: true }).click();
    await expect.poll(savedMarks).toEqual(expected.slice(0, -1));
    await page.getByRole('button', { name: 'やり直す', exact: true }).click();
    await expect.poll(savedMarks).toEqual(expected);
    await page.reload();
    await expect(penKind).toHaveValue('brush');
    await checkInk();
  });

  test('Pencil strokes stay continuous when a detailed batch loses contact flags', async ({
    page,
  }) => {
    await demo(page);
    await page.getByRole('button', { name: '白紙を追加', exact: true }).click();
    await expect(page.getByLabel('ページ番号')).toHaveValue('2');
    await page.getByLabel('ペンの太さ', { exact: true }).selectOption('1');
    const stage = page.getByTestId('stage');
    const rect = (await stage.boundingBox())!;
    const x = Math.round(rect.x + rect.width / 2 - 105);
    const y = rect.y + rect.height / 2 - 20;
    await stage.evaluate(
      async (el, pos) => {
        HTMLElement.prototype.setPointerCapture = () => {};
        const send = (
          type: string,
          dx: number,
          dy: number,
          samples?: { clientX: number; clientY: number; pressure: number; buttons: number }[],
          contact = true,
        ) => {
          const event = new PointerEvent(type, {
            bubbles: true,
            pointerType: 'pen',
            pointerId: 43,
            isPrimary: true,
            clientX: pos.x + dx,
            clientY: pos.y + dy,
            pressure: contact ? 0.07 : 0,
            buttons: contact ? 1 : 0,
          });
          if (samples) Object.defineProperty(event, 'getCoalescedEvents', { value: () => samples });
          el.dispatchEvent(event);
        };
        send('pointerdown', 0, 0);
        const slope = 43 / 204;
        for (let i = 1; i <= 12; i++) {
          const dx = 17 * i;
          send(
            'pointermove',
            dx - 4,
            dx * slope - 0.8,
            [dx - 8, dx].map((offset) => ({
              clientX: pos.x + offset,
              clientY: pos.y + offset * slope,
              pressure: 0.07,
              buttons: 1,
            })),
          );
          await new Promise(requestAnimationFrame);
        }
        // Browsers without detailed samples still contribute the dispatched point.
        send('pointermove', 218, 218 * slope, []);
        const unmarked = (offset: number) => [
          {
            clientX: pos.x + offset,
            clientY: pos.y + offset * slope,
            pressure: 0,
            buttons: 0,
          },
        ];
        for (const offset of [231, 245, 258]) {
          send('pointermove', offset, offset * slope, unmarked(offset - 4));
          await new Promise(requestAnimationFrame);
        }
        send('pointermove', 270, 68, unmarked(266), false);
      },
      { x, y },
    );
    const gaps = (selector: string) =>
      page.locator(selector).evaluate(
        (c: HTMLCanvasElement, pos) => {
          const box = c.getBoundingClientRect();
          const ratio = c.width / box.width;
          const w = Math.round(240 * ratio);
          const h = Math.round(67 * ratio);
          const rgba = c
            .getContext('2d')!
            .getImageData(
              Math.floor((pos.x + 10 - box.x) * ratio),
              Math.floor((pos.y - 5 - box.y) * ratio),
              w,
              h,
            ).data;
          let empty = 0;
          for (let i = 0; i < w; i++) {
            let covered = false;
            for (let j = 0; j < h && !covered; j++) covered = rgba[(j * w + i) * 4 + 3] > 16;
            if (!covered) empty++;
          }
          return empty;
        },
        { x, y },
      );
    await expect.poll(() => gaps('.ink-draft-canvas')).toBe(0);
    await pointer(page, 'pointerup', 43, 'pen', x + 280, y + 77);
    await expect.poll(() => gaps('.ink-canvas')).toBe(0);
    const pdf = (await page.getByTestId('pdf-page').boundingBox())!;
    await expect
      .poll(async () => {
        const blank = (await stored(page))[0].pages[1];
        return blank.strokes[0]?.points.map((p: { x: number }) =>
          Math.round(pdf.x + (p.x / blank.width) * pdf.width - x),
        );
      })
      .toEqual([
        0,
        ...Array.from({ length: 12 }, (_, i) => {
          const dx = 17 * (i + 1);
          return [dx - 8, dx];
        }).flat(),
        218,
        231,
        245,
        258,
      ]);
  });

  test('native Pencil contact supplies the path without pressure or hover samples', async ({
    page,
  }) => {
    await demo(page);
    const paper = (await page.getByTestId('pdf-page').boundingBox())!;
    const x = paper.x + paper.width * 0.25;
    const y = paper.y + paper.height * 0.3;
    await page.getByTestId('stage').evaluate(() => {
      HTMLElement.prototype.setPointerCapture = () => {};
    });
    const contact = (dx: number, dy = dx / 4) => ({
      identifier: 7,
      clientX: x + dx,
      clientY: y + dy,
      touchType: 'stylus',
      force: dx === 32 ? 0.9 : 0,
    });
    await nativeTouch(page, 'touchstart', [contact(0)]);
    await pointer(page, 'pointerdown', 43, 'pen', x, y, { pressure: 0.05 });
    for (const dx of [16, 32, 48, 64]) {
      const c = contact(dx);
      await pointer(page, 'pointermove', 43, 'pen', c.clientX, c.clientY, {
        buttons: dx === 32 ? 1 : 0,
        pressure: 0,
      });
      await nativeTouch(page, 'touchmove', [c]);
    }
    await nativeTouch(page, 'touchend', [], [contact(82, -30)]);
    await pointer(page, 'pointermove', 43, 'pen', x + 88, y - 30, { buttons: 0, pressure: 0 });
    await pointer(page, 'pointerup', 43, 'pen', x + 95, y - 45);
    await expect
      .poll(async () => {
        const pg = (await stored(page))[0].pages[0];
        return pg.strokes[0]?.points.map((p: { x: number; y: number; p: number }) => [
          Math.round(paper.x + (p.x / pg.width) * paper.width - x),
          Math.round(paper.y + (p.y / pg.height) * paper.height - y),
          p.p,
        ]);
      })
      .toEqual([0, 16, 32, 48, 64].map((dx) => [dx, dx / 4, 0.5]));
  });
});

test('Pencil paint takes priority over PDF refresh and lift-off cannot extend the stroke', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await demo(page);
  await page.evaluate(() => {
    HTMLElement.prototype.setPointerCapture = () => {};
    const clear = CanvasRenderingContext2D.prototype.clearRect;
    CanvasRenderingContext2D.prototype.clearRect = function (x, y, width, height) {
      if (this.canvas.classList.contains('ink-draft-canvas'))
        this.canvas.dataset.clearWidth = String(width);
      clear.call(this, x, y, width, height);
    };
  });
  const stage = (await page.getByTestId('stage').boundingBox())!;
  const start = stage.x + stage.width / 2 - 155;
  const y = stage.y + stage.height / 2;
  await page.getByLabel('表示倍率').evaluate(
    async (select: HTMLSelectElement, at) => {
      select.value = '2';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
      document.querySelector('[data-testid=stage]')!.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          pointerId: 41,
          pointerType: 'pen',
          isPrimary: true,
          button: 0,
          buttons: 1,
          pressure: 0.06,
          clientX: at.x,
          clientY: at.y,
        }),
      );
    },
    { x: start, y },
  );
  await expect(page.getByLabel('表示倍率')).toHaveValue('2');
  for (let i = 1; i <= 10; i++)
    await pointer(page, 'pointermove', 41, 'pen', start + i * 15, y, { pressure: 0.06 });
  const draft = page.locator('.ink-draft-canvas');
  await expect(draft).toHaveAttribute('data-clear-width');
  await page.waitForTimeout(450);
  await expect(page.locator('.pdf-detail-layer canvas')).toHaveCount(0);
  await draft.evaluate((canvas) => canvas.removeAttribute('data-clear-width'));
  const end = start + 170;
  await pointer(page, 'pointermove', 41, 'pen', end, y, { pressure: 0.06 });
  await expect
    .poll(async () => Number(await draft.getAttribute('data-clear-width')))
    .toBeGreaterThan(0);
  expect(Number(await draft.getAttribute('data-clear-width'))).toBeLessThan(90);
  const readInk = (selector: string) =>
    page.locator(selector).evaluate(
      (c: HTMLCanvasElement, pos) => {
        const r = c.getBoundingClientRect();
        const image = c
          .getContext('2d')!
          .getImageData(Math.floor(pos.start - r.x - 10), Math.floor(pos.y - r.y - 12), 205, 105);
        return Array.from({ length: image.width * image.height }, (_, i) => image.data[i * 4 + 3]);
      },
      { start, y },
    );
  const live = await readInk('.ink-draft-canvas');
  expect(live.reduce((sum, alpha) => sum + alpha, 0)).toBeGreaterThan(5000);
  await pointer(page, 'pointermove', 41, 'pen', end + 45, y + 60, { buttons: 0, pressure: 0 });
  await pointer(page, 'pointerup', 41, 'pen', end + 80, y + 85, { pressure: 0 });
  // Raster clipping can round the alpha of edge pixels differently.
  await expect
    .poll(async () => {
      const saved = await readInk('.ink-canvas');
      return saved.reduce((sum, alpha, i) => sum + Math.abs(alpha - live[i]), 0);
    })
    .toBeLessThan(32);
  await expect(page.locator('.pdf-detail-layer canvas')).toBeVisible();
  const paper = (await page.getByTestId('pdf-page').boundingBox())!;
  await expect
    .poll(async () => {
      const p = (await stored(page))[0].pages[0];
      return (p.strokes[0]?.points.at(-1)?.x / p.width) * paper.width + paper.x;
    })
    .toBeCloseTo(end, 0);
});

test.describe('pen shape snapping', () => {
  // Read the independent draft canvas to verify the shape is visible before lift.
  const draftAlpha = (page: Page, x: number, y: number, radius = 2) =>
    page.locator('.ink-draft-canvas').evaluate(
      (canvas: HTMLCanvasElement, at) => {
        const bounds = canvas.getBoundingClientRect();
        const cx = Math.floor(((at.x - bounds.left) / bounds.width) * canvas.width);
        const cy = Math.floor(((at.y - bounds.top) / bounds.height) * canvas.height);
        const span = at.radius * 2 + 1;
        return canvas
          .getContext('2d')!
          .getImageData(cx - at.radius, cy - at.radius, span, span)
          .data.some((value, i) => i % 4 === 3 && value > 0);
      },
      { x, y, radius },
    );
  const strokes = async (page: Page): Promise<Stroke[]> =>
    (await stored(page))[0]?.pages[0]?.strokes ?? [];

  test('holding a native Pencil stroke previews a straight line and saves a single undoable mark', async ({
    page,
  }) => {
    await demo(page);
    const stage = page.getByTestId('stage');
    const paper = (await page.getByTestId('pdf-page').boundingBox())!;
    const x = Math.round(paper.x + paper.width * 0.25);
    const y = Math.round(paper.y + paper.height * 0.35);
    const tip = (dx: number, dy = 0) => ({
      identifier: 45,
      clientX: x + dx,
      clientY: y + dy,
      touchType: 'stylus',
      force: 0.25,
    });
    await nativeTouch(page, 'touchstart', [tip(0)]);
    for (const [index, offset] of [3, 7, 2, -4, -2, 0, 4, 5, 1, -3, 0, 0].entries()) {
      await nativeTouch(page, 'touchmove', [tip((index + 1) * 12, offset)]);
    }

    await expect(stage).toHaveAttribute('data-shape-snap', 'line');
    await expect.poll(() => draftAlpha(page, x + 24, y)).toBe(true);
    expect(await draftAlpha(page, x + 24, y + 7)).toBe(false);
    expect(await strokes(page)).toHaveLength(0);

    // Safari can report a different position at lift-off. It must not pull the line or add a tail.
    await nativeTouch(page, 'touchend', [], [tip(175, 35)]);
    await expect(stage).not.toHaveAttribute('data-shape-snap', 'line');
    await expect.poll(async () => (await strokes(page)).length).toBe(1);
    const savedPage = (await stored(page))[0].pages[0];
    const points = (await strokes(page))[0].points;
    expect(points).toHaveLength(2);
    const [first, last] = points;
    expect(first.y).toBeCloseTo(last.y, 4);
    expect(((last.x - first.x) / savedPage.width) * paper.width).toBeCloseTo(144, 2);
    const undo = page.getByRole('button', { name: '元に戻す', exact: true });
    await undo.click();
    await expect(undo).toBeDisabled();
    await expect.poll(async () => (await strokes(page)).length).toBe(0);
  });

  test('holding an irregular mouse loop previews and persists a true circle', async ({ page }) => {
    await demo(page);
    const stage = page.getByTestId('stage');
    const paper = (await page.getByTestId('pdf-page').boundingBox())!;
    const x = paper.x + paper.width * 0.5;
    const y = paper.y + paper.height * 0.45;
    const radius = 54;
    await page.mouse.move(x + radius, y);
    await page.mouse.down();
    for (let step = 1; step <= 30; step++) {
      const angle = (step * (2 * Math.PI - 0.11)) / 30;
      const r = radius + 3 * Math.sin(3 * angle);
      await page.mouse.move(x + r * Math.cos(angle), y + r * Math.sin(angle));
    }

    await expect(stage).toHaveAttribute('data-shape-snap', 'circle');
    await expect.poll(() => draftAlpha(page, x, y + radius, 4)).toBe(true);
    expect(await draftAlpha(page, x, y)).toBe(false);
    await page.mouse.up();
    await expect.poll(async () => (await strokes(page)).length).toBe(1);
    const saved = (await strokes(page))[0];
    expect(saved.circle).toBeDefined();
    const circle = saved.circle!;
    expect(saved.points.length).toBeGreaterThanOrEqual(16);
    for (const point of saved.points) {
      expect(Math.hypot(point.x - circle.x, point.y - circle.y)).toBeCloseTo(circle.radius, 3);
    }
    expect(saved.points.at(-1)!.x).toBeCloseTo(saved.points[0].x, 3);
    expect(saved.points.at(-1)!.y).toBeCloseTo(saved.points[0].y, 3);

    await page.reload();
    await expect(page.getByTestId('pdf-page')).toBeVisible();
    expect(await strokes(page)).toEqual([saved]);
  });

  const polygons = [
    {
      kind: 'triangle',
      corners: [
        [0, 0],
        [132, 0],
        [55, 104],
      ],
    },
    {
      kind: 'quadrilateral',
      corners: [
        [0, 0],
        [128, 0],
        [114, 92],
        [10, 92],
      ],
    },
  ] as const;

  for (const { kind, corners } of polygons) {
    test(`holding a closed Pencil ${kind} previews and saves one undoable shape`, async ({
      page,
    }) => {
      await demo(page);
      const stage = page.getByTestId('stage');
      const paper = (await page.getByTestId('pdf-page').boundingBox())!;
      const x = Math.round(paper.x + paper.width * 0.3);
      const y = Math.round(paper.y + paper.height * 0.35);
      const tip = (dx: number, dy: number) => ({
        identifier: 46,
        clientX: x + dx,
        clientY: y + dy,
        touchType: 'stylus',
        force: 0.4,
      });

      await nativeTouch(page, 'touchstart', [tip(...corners[0])]);
      for (const [index, [fromX, fromY]] of corners.entries()) {
        const [toX, toY] = corners[index + 1] ?? [3, 2];
        for (let step = 1; step <= 8; step++) {
          const fraction = step / 8;
          const wobble = 2 * Math.sin(Math.PI * 2 * fraction);
          await nativeTouch(page, 'touchmove', [
            tip(fromX + (toX - fromX) * fraction, fromY + (toY - fromY) * fraction + wobble),
          ]);
        }
      }

      await expect(stage).toHaveAttribute('data-shape-snap', kind);
      await expect.poll(() => draftAlpha(page, x + corners[1][0] / 2, y, 5)).toBe(true);
      expect(await strokes(page)).toHaveLength(0);

      // A trailing position from the lift event must not reopen the corrected shape.
      await nativeTouch(page, 'touchend', [], [tip(30, -15)]);
      await expect(stage).not.toHaveAttribute('data-shape-snap', kind);
      await expect.poll(async () => (await strokes(page)).length).toBe(1);
      const savedPage = (await stored(page))[0].pages[0];
      const { points } = (await strokes(page))[0];
      expect(points.at(-1)).toEqual(points[0]);
      const screenPoints = points.map((point) => ({
        x: paper.x + (point.x / savedPage.width) * paper.width,
        y: paper.y + (point.y / savedPage.height) * paper.height,
      }));
      for (const [dx, dy] of corners) {
        expect(
          screenPoints.some((point) => Math.hypot(point.x - x - dx, point.y - y - dy) < 9),
        ).toBe(true);
      }

      const undo = page.getByRole('button', { name: '元に戻す', exact: true });
      await undo.click();
      await expect(undo).toBeDisabled();
      await expect.poll(async () => (await strokes(page)).length).toBe(0);
    });
  }

  test('keeps moving, short, and highlighter strokes freehand', async ({ page }) => {
    await demo(page);
    const stage = page.getByTestId('stage');
    const paper = (await page.getByTestId('pdf-page').boundingBox())!;
    const x = paper.x + paper.width * 0.25;
    const y = paper.y + paper.height * 0.35;

    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let step = 1; step <= 8; step++) {
      // Total contact lasts longer than the hold delay, but the pen keeps moving.
      await page.waitForTimeout(125);
      await expect(stage).not.toHaveAttribute('data-shape-snap');
      await page.mouse.move(x + step * 16, y + 3 * Math.sin(step));
    }
    await expect(stage).not.toHaveAttribute('data-shape-snap');
    await page.mouse.up();

    await page.mouse.move(x, y + 35);
    await page.mouse.down();
    await page.mouse.move(x + 9, y + 37, { steps: 5 });
    await page.waitForTimeout(800);
    await expect(stage).not.toHaveAttribute('data-shape-snap');
    await page.mouse.up();

    await page.getByRole('button', { name: '蛍光ペン', exact: true }).click();
    await page.mouse.move(x, y + 70);
    await page.mouse.down();
    await page.mouse.move(x + 144, y + 70, { steps: 12 });
    await page.waitForTimeout(800);
    await expect(stage).not.toHaveAttribute('data-shape-snap');
    await page.mouse.up();

    await expect.poll(async () => (await strokes(page)).length).toBe(3);
    const [moving, short, highlighter] = await strokes(page);
    expect(moving.points.length).toBeGreaterThan(2);
    expect(short.points.length).toBeGreaterThan(2);
    expect(highlighter.points.length).toBeGreaterThan(2);
    expect(highlighter.tool).toBe('highlighter');
  });
});

test('light Pencil strokes stay continuous and ink history updates without repainting the whole page', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await demo(page);
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open('lectern');
      request.onsuccess = () => resolve(request.result);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('projects', 'readwrite');
      const store = tx.objectStore('projects');
      const request = store.getAll();
      request.onsuccess = () => {
        const project = request.result[0];
        project.pages[0].strokes = Array.from({ length: 120 }, (_, i) => ({
          id: `sample-${i}`,
          tool: 'pen',
          color: '#183e3a',
          width: 2.5,
          points: [{ x: 160 + (i % 20) * 12, y: 280 + Math.floor(i / 20) * 12, p: 0.5 }],
        }));
        store.put(project);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await page.reload();
  await page.getByLabel('表示倍率').selectOption('2');
  const detail = page.locator('.pdf-detail-layer canvas');
  await expect(detail).toBeVisible();
  const ink = page.getByTestId('ink-canvas');
  await expect(ink).toBeVisible();
  await detail.evaluate((canvas) => canvas.setAttribute('data-test-original', ''));
  await page.evaluate(() => {
    HTMLElement.prototype.setPointerCapture = () => {};
    const fill = CanvasRenderingContext2D.prototype.fill;
    CanvasRenderingContext2D.prototype.fill = function (...args: unknown[]) {
      if (this.canvas.classList.contains('ink-canvas'))
        this.canvas.dataset.fillCount = String(Number(this.canvas.dataset.fillCount ?? 0) + 1);
      Reflect.apply(fill, this, args);
    };
    const stage = document.querySelector('[data-testid="stage"]')!;
    const rect = document.querySelector('[data-testid="pdf-page"]')!.getBoundingClientRect();
    for (let i = 0; i <= 36; i++) {
      stage.dispatchEvent(
        new PointerEvent(i === 0 ? 'pointerdown' : 'pointermove', {
          bubbles: true,
          pointerType: 'pen',
          pointerId: 31,
          isPrimary: true,
          buttons: 1,
          clientX: rect.x + rect.width * (0.33 + 0.33 * (i / 36)),
          clientY: rect.y + rect.height * 0.62,
          pressure: i % 2 ? 0.015 : 0.001,
        }),
      );
    }
  });
  const coverage = (selector: string) =>
    page.locator(selector).evaluate((canvas: HTMLCanvasElement) => {
      const paper = document.querySelector('[data-testid="pdf-page"]')!.getBoundingClientRect();
      const box = canvas.getBoundingClientRect();
      const start = Math.round(((paper.x + paper.width * 0.36 - box.x) * canvas.width) / box.width);
      const end = Math.round(((paper.x + paper.width * 0.63 - box.x) * canvas.width) / box.width);
      const y = Math.floor(((paper.y + paper.height * 0.62 - box.y) * canvas.height) / box.height);
      const pixels = canvas.getContext('2d')!.getImageData(start, y - 2, end - start, 5).data;
      let gaps = 0;
      for (let x = 0; x < end - start; x++)
        if ([0, 1, 2, 3, 4].every((dy) => pixels[(dy * (end - start) + x) * 4 + 3] < 40)) gaps++;
      return { gaps, width: end - start };
    });
  await expect.poll(async () => (await coverage('.ink-draft-canvas')).gaps).toBe(0);
  await expect(ink).not.toHaveAttribute('data-fill-count');

  // A system cancellation can end Pencil contact before a pointerup arrives.
  await pointer(page, 'pointercancel', 31, 'pen', 0, 0);
  await expect.poll(async () => (await coverage('.ink-canvas')).gaps).toBe(0);
  await expect(ink).toHaveAttribute('data-fill-count', '1');
  await page.getByRole('button', { name: '元に戻す', exact: true }).click();
  const undone = await coverage('.ink-canvas');
  expect(undone.gaps).toBe(undone.width);
  await expect(ink).toHaveAttribute('data-fill-count', '1');
  await page.getByRole('button', { name: 'やり直す', exact: true }).click();
  expect((await coverage('.ink-canvas')).gaps).toBe(0);
  await expect(ink).toHaveAttribute('data-fill-count', '2');
  await expect(detail).toHaveAttribute('data-test-original');
  await expect.poll(async () => (await stored(page))[0].pages[0].strokes.length).toBe(121);
});

test('Safari touch fallback flips pages while zoomed and never double-turns a Pointer gesture', async ({
  page,
}) => {
  await demo(page);
  await page.getByLabel('ページ表示').selectOption('single');
  await page.getByLabel('表示倍率').selectOption('2');
  const r = (await page.getByTestId('stage').boundingBox())!,
    x = r.x + r.width * 0.6,
    y = r.y + r.height * 0.5;
  const start = { identifier: 1, clientX: x, clientY: y },
    end = { ...start, clientX: x - 120 };
  await nativeTouch(page, 'touchstart', [start]);
  await nativeTouch(page, 'touchmove', [end]);
  await nativeTouch(page, 'touchend', [], [end]);
  await expect(page.getByLabel('ページ番号')).toHaveValue('2');
  const back = { identifier: 2, clientX: x - 120, clientY: y },
    backEnd = { ...back, clientX: x };
  await nativeTouch(page, 'touchstart', [back]);
  await nativeTouch(page, 'touchmove', [backEnd]);
  await nativeTouch(page, 'touchend', [], [backEnd]);
  await expect(page.getByLabel('ページ番号')).toHaveValue('1');
  await page.evaluate(() => {
    HTMLElement.prototype.setPointerCapture = function () {};
  });
  await pointer(page, 'pointerdown', 20, 'touch', x, y);
  await nativeTouch(page, 'touchstart', [start]);
  await pointer(page, 'pointermove', 20, 'touch', x - 120, y);
  await nativeTouch(page, 'touchmove', [end]);
  await pointer(page, 'pointerup', 20, 'touch', x - 120, y);
  await nativeTouch(page, 'touchend', [], [end]);
  await expect(page.getByLabel('ページ番号')).toHaveValue('2');
  await nativeTouch(page, 'touchstart', [start]);
  await nativeTouch(page, 'touchmove', [{ ...start, clientY: y - 130 }]);
  await nativeTouch(page, 'touchend', [], [{ ...start, clientY: y - 130 }]);
  await expect(page.getByLabel('ページ番号')).toHaveValue('2');
  const stylus = { ...start, touchType: 'stylus' },
    stylusEnd = { ...end, touchType: 'stylus' };
  await nativeTouch(page, 'touchstart', [stylus]);
  await nativeTouch(page, 'touchmove', [stylusEnd]);
  await nativeTouch(page, 'touchend', [], [stylusEnd]);
  await expect(page.getByLabel('ページ番号')).toHaveValue('2');
  await pointer(page, 'pointerdown', 30, 'touch', x, y, { width: 60, height: 50 });
  await nativeTouch(page, 'touchstart', [start]);
  await nativeTouch(page, 'touchmove', [end]);
  await pointer(page, 'pointerup', 30, 'touch', x - 120, y, { width: 60, height: 50 });
  await nativeTouch(page, 'touchend', [], [end]);
  await expect(page.getByLabel('ページ番号')).toHaveValue('3');
});

test('iPad-sized layout keeps editing controls and ink palettes in the fullscreen fallback', async ({
  page,
  browserName,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(document, 'fullscreenEnabled', { get: () => false, configurable: true });
    if (!localStorage.getItem('lectern.input'))
      localStorage.setItem(
        'lectern.input',
        JSON.stringify({ presets: ['#183e3a', '#cf4d44', '#345678'] }),
      );
  });
  await page.setViewportSize({ width: 1024, height: 768 });
  await demo(page);
  await page.addStyleTag({ content: '.app{padding:24px 14px 20px!important;}' });
  for (const name of ['更新確認', '書き出す', '全画面表示']) {
    const button =
      name === '書き出す'
        ? page.locator('.export-menu>summary')
        : page.getByRole('button', { name, exact: true });
    const r = (await button.boundingBox())!;
    expect(r.y).toBeGreaterThanOrEqual(24);
    expect(r.x + r.width).toBeLessThanOrEqual(1010);
    expect(r.y + r.height).toBeLessThan(748);
  }
  const swatch = (tool: string, slot: number) =>
    page.getByRole('button', { name: `${tool}のカラープリセット${slot}`, exact: true });
  for (let i = 1; i <= 3; i++) await expect(swatch('ペン', i)).toBeVisible();
  await expect(swatch('ペン', 3)).toHaveCSS('--swatch', '#345678');
  await swatch('ペン', 2).click();
  await expect(page.getByLabel('ペンの色', { exact: true })).toHaveValue('#cf4d44');
  await page.getByLabel('入力設定', { exact: true }).click();
  const changePreset = (label: string, color: string) =>
    page.getByLabel(label, { exact: true }).evaluate((el: HTMLInputElement, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, color);
  await changePreset('ペンのプリセット2の色を変更', '#00aa55');
  await expect(page.getByLabel('ペンの色', { exact: true })).toHaveValue('#00aa55');
  await page.getByRole('button', { name: '全画面表示', exact: true }).click();
  await expect(page.locator('.app')).toHaveClass(/is-fullscreen/);
  await expect(page.getByRole('button', { name: '選択', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'YouTube挿入' })).toBeVisible();
  const documents = page.getByRole('button', { name: '資料メニュー', exact: true });
  await documents.click();
  await expect(page.getByRole('button', { name: '更新確認', exact: true })).toBeVisible();
  await expect(page.locator('.export-menu>summary')).toBeVisible();
  await documents.click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  const penWidth = page.getByLabel('ペンの太さ', { exact: true });
  const highlighterWidth = page.getByLabel('蛍光ペンの太さ', { exact: true });
  const penSlider = page.getByRole('slider', { name: 'ペンの太さを調整', exact: true });
  const highlighterSlider = page.getByRole('slider', { name: '蛍光ペンの太さを調整', exact: true });
  const dot = page.locator('.nib-dot');
  const initialDiameter = (await dot.boundingBox())!.width;
  const sliderBounds = (await penSlider.boundingBox())!;
  expect(sliderBounds.x).toBeGreaterThanOrEqual(14);
  expect(sliderBounds.x + sliderBounds.width).toBeLessThanOrEqual(1010);
  await penSlider.click({ position: { x: sliderBounds.width * 0.75, y: sliderBounds.height / 2 } });
  expect(Number(await penWidth.inputValue())).toBeGreaterThan(2.5);
  await expect(penWidth).toHaveValue(await penSlider.inputValue());
  await penWidth.selectOption('7');
  await expect(penSlider).toHaveValue('7');
  await penSlider.press('ArrowRight');
  await expect(penWidth).toHaveValue('7.1');
  const largerDot = (await dot.boundingBox())!;
  expect(largerDot.width).toBeGreaterThan(initialDiameter);
  expect(largerDot.height).toBeCloseTo(largerDot.width, 1);
  const highlighter = page.getByRole('button', { name: '蛍光ペン', exact: true });
  await highlighter.click();
  await expect(highlighterWidth).toHaveValue('12.5');
  await highlighterWidth.selectOption('35');
  await expect(highlighterSlider).toHaveValue('35');
  await highlighterSlider.press('ArrowLeft');
  await expect(highlighterWidth).toHaveValue('34.9');
  for (const [i, color] of ['#fff200', '#ff45bf', '#a6ff00'].entries()) {
    await expect(swatch('蛍光ペン', i + 1)).toBeVisible();
    await expect(swatch('蛍光ペン', i + 1)).toHaveCSS('--swatch', color);
  }
  await swatch('蛍光ペン', 2).click();
  const paper = (await page.getByTestId('pdf-page').boundingBox())!;
  const draw = async (fraction: number) => {
    const y = paper.y + paper.height * fraction;
    await page.mouse.move(paper.x + paper.width * 0.25, y);
    await page.mouse.down();
    await page.mouse.move(paper.x + paper.width * 0.65, y, { steps: 8 });
    await page.mouse.up();
  };
  await draw(0.4);
  await page.getByRole('button', { name: 'ペン', exact: true }).click();
  await expect(penWidth).toHaveValue('7.1');
  await expect(swatch('ペン', 2)).toHaveAttribute('aria-pressed', 'true');
  await draw(0.6);
  await highlighter.click();
  await expect(highlighterWidth).toHaveValue('34.9');
  await expect(swatch('蛍光ペン', 2)).toHaveAttribute('aria-pressed', 'true');
  await expect
    .poll(async () => {
      const strokes = (await stored(page))[0].pages[0].strokes;
      return strokes.map(
        ({ tool, color, width }: { tool: string; color: string; width: number }) => [
          tool,
          color,
          width,
        ],
      );
    })
    .toEqual([
      ['highlighter', '#ff45bf', 34.9],
      ['pen', '#00aa55', 7.1],
    ]);
  await page.getByLabel('入力設定', { exact: true }).click();
  await changePreset('蛍光ペンのプリセット2の色を変更', '#ff7a20');
  await expect(swatch('蛍光ペン', 2)).toHaveCSS('--swatch', '#ff7a20');
  await page.getByLabel('入力設定', { exact: true }).click();
  await page.screenshot({ path: `artifacts/ipad-layout-${browserName}.png` });
  await page.reload();
  await expect(penWidth).toHaveValue('7.1');
  await expect(penSlider).toHaveValue('7.1');
  await expect(swatch('ペン', 2)).toHaveCSS('--swatch', '#00aa55');
  await highlighter.click();
  await expect(highlighterWidth).toHaveValue('34.9');
  await expect(highlighterSlider).toHaveValue('34.9');
  await expect(swatch('蛍光ペン', 2)).toHaveCSS('--swatch', '#ff7a20');
});

test('hiding the footer lets the PDF fill the iPad bottom safe area', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await demo(page);
  const inset = 20;
  await page.addStyleTag({ content: `.app { --safe-area-bottom: ${inset}px; }` });
  const stage = page.getByTestId('stage');
  const footer = page.locator('.editor-footer');
  const addBlank = page.getByRole('button', { name: '白紙を追加', exact: true });
  const bottomGap = (target: typeof stage) =>
    target.evaluate((element) => {
      const bottom = element.closest('.app')!.getBoundingClientRect().bottom;
      return bottom - element.getBoundingClientRect().bottom;
    });
  const settings = page.getByLabel('入力設定', { exact: true });
  const showFooter = page.getByRole('checkbox', { name: '下部バーを表示', exact: true });
  expect(await bottomGap(footer)).toBeCloseTo(inset);
  const originalStageGap = await bottomGap(stage);

  await settings.click();
  await showFooter.uncheck();
  await settings.click();
  await expect(footer).toHaveCount(0);
  expect((await page.locator('.toolbar').boundingBox())!.height).toBeLessThan(85);
  expect(await bottomGap(stage)).toBeCloseTo(0);
  await expect.poll(() => bottomGap(page.getByTestId('pdf-page'))).toBeCloseTo(0, 0);
  expect(await bottomGap(addBlank)).toBeGreaterThanOrEqual(inset);
  await expect(page.getByText('ページ・表示', { exact: true })).toHaveCount(0);

  await settings.click();
  await showFooter.check();
  await settings.click();
  expect(await bottomGap(footer)).toBeCloseTo(inset);
  expect(await bottomGap(stage)).toBeCloseTo(originalStageGap);
});

test('nib samples match the displayed ink at the current fit and zoom', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await demo(page);
  const pageWidth = (await stored(page))[0].pages[0].width;
  const paper = page.getByTestId('pdf-page');
  const compareScale = async (width: number) => {
    await expect
      .poll(async () => {
        const display = (await paper.boundingBox())!;
        const dot = (await page.locator('.nib-dot').boundingBox())!;
        return Math.abs(dot.width - (display.width / pageWidth) * width);
      })
      .toBeLessThan(0.07);
  };
  await page.getByLabel('ペンの太さ', { exact: true }).selectOption('10');
  await compareScale(10);
  await page.getByLabel('表示方法').selectOption('width');
  await compareScale(10);
  await page.getByLabel('表示倍率').selectOption('3');
  await compareScale(10);

  await page.getByLabel('用紙上に太さの見本を表示').click();
  const sample = page.locator('.page-nib-dot');
  const dot = (await sample.boundingBox())!;
  const x = dot.x + dot.width / 2;
  const y = dot.y + dot.height / 2;
  await page.mouse.click(x, y);
  await expect(sample).toBeHidden();
  // Compare against the actual ink pixels of a normal-pressure tap.
  const canvas = page.getByTestId('ink-canvas');
  await expect
    .poll(async () => {
      const painted = await canvas.evaluate((el: HTMLCanvasElement, screenX) => {
        const rect = el.getBoundingClientRect();
        const column = Math.round(((screenX - rect.left) * el.width) / rect.width);
        const pixels = el.getContext('2d')!.getImageData(column, 0, 1, el.height).data;
        let rows = 0;
        for (let i = 3; i < pixels.length; i += 4) if (pixels[i] >= 128) rows++;
        return (rows * rect.height) / el.height;
      }, x);
      return Math.abs(painted - dot.width);
    })
    .toBeLessThan(2);

  await page.setViewportSize({ width: 768, height: 1024 });
  await compareScale(10);
  await page.getByRole('button', { name: '蛍光ペン', exact: true }).click();
  await page.getByLabel('蛍光ペンの太さ', { exact: true }).selectOption('50');
  await page.getByLabel('表示倍率').selectOption('10');
  await compareScale(50);
  await page.getByLabel('用紙上に太さの見本を表示').click();
  const fullSize = (await sample.boundingBox())!;
  expect(fullSize.width).toBeCloseTo((await page.locator('.nib-dot').boundingBox())!.width, 1);
  expect(fullSize.width).toBeGreaterThan((await page.locator('.nib-preview').boundingBox())!.width);
});

test('a small Shorts placement plays upright at the saved size and can enlarge on demand', async ({
  page,
}) => {
  await mockYoutube(page);
  await demo(page);
  await page.getByRole('button', { name: 'YouTube挿入' }).click();
  await page
    .getByLabel('YouTube URL')
    .fill('https://www.youtube.com/shorts/M7lc1UVf-VE?si=example');
  await page.getByRole('button', { name: 'このページに追加' }).click();
  await expect(page.getByTestId('video-box')).toBeVisible();
  await expect.poll(async () => (await stored(page))[0].pages[0].videos[0]?.height).toBe(160);
  await page
    .getByRole('button', { name: 'サムネイルを選択', exact: true })
    .click({ position: { x: 3, y: 3 } });
  await page.getByTitle('動画を横長にする', { exact: true }).click();
  await expect.poll(async () => (await stored(page))[0].pages[0].videos[0].width).toBe(160);
  await page.getByTitle('動画を縦長にする', { exact: true }).click();
  for (let i = 0; i < 4; i++) await page.getByTitle('サムネイルを小さく', { exact: true }).click();
  await expect.poll(async () => (await stored(page))[0].pages[0].videos[0].height).toBeCloseTo(64);
  const savedVideo = (await stored(page))[0].pages[0].videos[0];
  const paper = page.getByTestId('pdf-page');
  const regularHeight = (await paper.boundingBox())!.height;
  await page.getByRole('button', { name: '全画面表示', exact: true }).click();
  await expect
    .poll(async () => (await paper.boundingBox())!.height)
    .toBeGreaterThan(regularHeight + 20);
  const before = (await page.getByTestId('video-box').boundingBox())!;
  expect(before.width).toBeLessThan(80);
  expect(before.width / before.height).toBeCloseTo(9 / 16);
  await page.getByRole('button', { name: '動画をページ内で再生' }).click();
  await expect(page.getByTitle('YouTube動画', { exact: true })).toBeVisible();
  const iframe = page.getByTitle('YouTube動画', { exact: true });
  const controls = page.getByRole('group', { name: '動画の再生操作' });
  await expect(page.locator('.video-handle')).toHaveCount(0);
  const r = (await iframe.boundingBox())!;
  expect(r.width).toBeCloseTo(before.width, 0);
  expect(r.height).toBeCloseTo(before.height, 0);
  expect(r.x).toBeCloseTo(before.x, 0);
  expect(r.y).toBeCloseTo(before.y, 0);
  expect(await iframe.evaluate((el) => el.clientWidth)).toBeGreaterThanOrEqual(200);
  await iframe.evaluate((el) => el.setAttribute('data-instance', 'original'));
  const controlsRect = (await controls.boundingBox())!;
  expect(controlsRect.y + controlsRect.height).toBeLessThan(r.y);
  await controls.getByTitle('動画を拡大', { exact: true }).click();
  const big = (await iframe.boundingBox())!;
  expect(big.width).toBeGreaterThan(160);
  expect(big.width / big.height).toBeCloseTo(9 / 16);
  await controls.getByTitle('配置サイズに戻す', { exact: true }).click();
  expect((await iframe.boundingBox())!.width).toBeCloseTo(before.width, 0);
  await expect(iframe).toHaveAttribute('data-instance', 'original');
  await expect(controls.getByTitle('動画を閉じる', { exact: true })).toHaveText('閉じる');
  await controls.getByTitle('動画を閉じる', { exact: true }).click();
  await expect(controls).toHaveCount(0);
  expect((await page.getByTestId('video-box').boundingBox())!.width).toBeCloseTo(before.width, 0);
  await page.getByRole('button', { name: '全画面表示を終了', exact: true }).click();
  await page.getByRole('button', { name: 'ペン', exact: true }).click();
  const select = page.getByRole('button', { name: 'サムネイルを選択', exact: true });
  const ribbon = page.locator('.video-handle');
  await expect(ribbon).toHaveCount(0);
  // The play area remains a one-tap shortcut after closing, including in Pen mode.
  await page.getByRole('button', { name: '動画をページ内で再生', exact: true }).click();
  await expect(iframe).toHaveAttribute('data-mock-instance', '2');
  await expect(ribbon).toHaveCount(0);
  await iframe.dispatchEvent('mock-ended');
  await expect(iframe).toHaveCount(0);
  await expect(ribbon).toHaveCount(0);
  await select.click({ position: { x: 3, y: 3 } });
  await expect(ribbon).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('video-box')).toBeVisible();
  expect((await stored(page))[0].pages[0].videos[0]).toEqual(savedVideo);
});

test('YouTube loop replays in place and the per-video setting survives reopening', async ({
  page,
}) => {
  await mockYoutube(page);
  await demo(page);
  await page.getByRole('button', { name: 'YouTube挿入' }).click();
  await page.getByLabel('YouTube URL').fill('https://youtu.be/M7lc1UVf-VE');
  await page.getByRole('button', { name: 'このページに追加' }).click();

  const play = page.getByRole('button', { name: '動画をページ内で再生', exact: true });
  const iframe = page.getByTitle('YouTube動画', { exact: true });
  const inline = page.getByRole('group', { name: '動画の再生操作', exact: true });
  const toolbar = page.locator('.toolbar');
  const repeat = { name: '繰り返し再生', exact: true };
  const inlineLoop = inline.getByRole('button', repeat);
  const toolbarLoop = toolbar.getByRole('button', repeat);
  const zoom = page.getByLabel('表示倍率');

  await play.click();
  await expect(inlineLoop).toHaveAttribute('aria-pressed', 'false');
  await inline.getByRole('button', { name: '動画のミュートを解除', exact: true }).click();
  await inlineLoop.click();
  await expect(inlineLoop).toHaveAttribute('aria-pressed', 'true');
  await expect(iframe).toHaveAttribute(
    'data-mock-calls',
    JSON.stringify(['mute', 'play:muted', 'unmute']),
  );

  await iframe.dispatchEvent('mock-ended');
  await iframe.dispatchEvent('mock-ended');
  await expect(iframe).toHaveAttribute(
    'data-mock-calls',
    JSON.stringify([
      'mute',
      'play:muted',
      'unmute',
      ['seek', 0, true],
      'play:audible',
      ['seek', 0, true],
      'play:audible',
    ]),
  );
  await expect(inline.getByRole('button', { name: '動画をミュート', exact: true })).toBeVisible();
  await expect.poll(async () => (await stored(page))[0]?.pages[0].videos[0]?.loop).toBe(true);

  // The toolbar takes over the same controls when the video is outside the viewport.
  await zoom.selectOption('10');
  await expect(toolbarLoop).toHaveAttribute('aria-pressed', 'true');
  await toolbar.getByRole('button', { name: '動画を閉じる', exact: true }).click();
  await expect(iframe).toHaveCount(0);
  await zoom.selectOption('1');
  await play.click();
  await expect(inlineLoop).toHaveAttribute('aria-pressed', 'true');

  await page.reload();
  await play.click();
  await expect(inlineLoop).toHaveAttribute('aria-pressed', 'true');
  await expect(iframe).toHaveAttribute('data-mock-calls', JSON.stringify(['mute', 'play:muted']));
  await iframe.dispatchEvent('mock-ended');
  await expect(iframe).toHaveAttribute(
    'data-mock-calls',
    JSON.stringify(['mute', 'play:muted', ['seek', 0, true], 'play:muted']),
  );
  await zoom.selectOption('10');
  await toolbarLoop.click();
  await expect(toolbarLoop).toHaveAttribute('aria-pressed', 'false');
  await iframe.dispatchEvent('mock-ended');
  await expect(iframe).toHaveCount(0);
});

test('YouTube interval repeat seeks within the video and remembers the saved range', async ({
  page,
}) => {
  await mockYoutube(page);
  await demo(page);
  await page.getByRole('button', { name: 'YouTube挿入' }).click();
  await page.getByLabel('YouTube URL').fill('https://youtu.be/M7lc1UVf-VE');
  await page.getByRole('button', { name: 'このページに追加' }).click();

  const box = page.getByTestId('video-box');
  const iframe = box.getByTitle('YouTube動画', { exact: true });
  const play = box.getByRole('button', { name: '動画をページ内で再生' });
  const loop = page.getByRole('button', { name: '繰り返し再生', exact: true });
  const settings = page.getByRole('button', { name: '区間リピートの設定', exact: true });
  const dialog = page.getByRole('dialog', { name: '区間リピートの設定' });
  const start = dialog.getByLabel('開始位置', { exact: true });
  const end = dialog.getByLabel('終了位置', { exact: true });
  const save = dialog.getByRole('button', { name: '区間を保存' });
  const progress = (time: number) =>
    iframe.evaluate(
      (el, time) => el.dispatchEvent(new CustomEvent('mock-progress', { detail: { time } })),
      time,
    );
  const currentTime = () =>
    iframe.evaluate((el) => {
      const detail = { time: -1 };
      el.dispatchEvent(new CustomEvent('mock-read-time', { detail }));
      return detail.time;
    });
  const storedVideo = async () => (await stored(page))[0]?.pages[0].videos[0];

  await play.click();
  await expect(box).toHaveAttribute('data-player-state', '1');
  await progress(3.25);
  await settings.click();
  await dialog.getByRole('button', { name: '現在の再生位置を開始位置に設定' }).click();
  await end.fill('2');
  await save.click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await end.fill('21');
  await save.click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await end.fill('9.5');
  await save.click();
  await expect(dialog).toBeHidden();
  await expect(loop).toHaveAttribute('aria-pressed', 'true');
  await expect
    .poll(async () => (await storedVideo())?.loopRange)
    .toEqual({ start: 3.25, end: 9.5 });
  await expect.poll(currentTime).toBe(3.25);

  await progress(9.6);
  await expect.poll(currentTime).toBe(3.25);
  await expect(iframe).toHaveAttribute('data-mock-instance', '1');
  await loop.click();
  await progress(12);
  await expect.poll(async () => (await storedVideo())?.loop).toBe(false);
  expect(await currentTime()).toBe(12);
  await loop.click();
  await expect.poll(currentTime).toBe(3.25);
  await expect.poll(async () => (await storedVideo())?.loop).toBe(true);

  await page.reload();
  await box.getByRole('button', { name: 'サムネイルを選択' }).click({ position: { x: 3, y: 3 } });
  await settings.click();
  await expect(start).toBeVisible();
  await expect(end).toBeVisible();
  await expect(dialog.getByRole('button', { name: '区間を解除' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await play.click();
  await expect(box).toHaveAttribute('data-player-state', '1');
  await expect.poll(currentTime).toBe(3.25);
  await progress(9.6);
  await expect.poll(currentTime).toBe(3.25);
  await settings.click();
  await dialog.getByRole('button', { name: '区間を解除' }).click();
  await expect(dialog).toBeHidden();
  await expect(loop).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await storedVideo())?.loopRange).toBeUndefined();
  await iframe.dispatchEvent('mock-ended');
  await expect.poll(currentTime).toBe(0);

  // A short video can end while the lecturer is still marking its range.
  await loop.click();
  await settings.click();
  await progress(20);
  await iframe.dispatchEvent('mock-ended');
  await expect(box).toHaveAttribute('data-player-state', '0');
  await dialog.getByRole('button', { name: '現在の再生位置を終了位置に設定' }).click();
  await start.fill('3');
  await save.click();
  await expect(box).toHaveAttribute('data-player-state', '1');
  await expect.poll(currentTime).toBe(3);
});

test('YouTube controls appear by default and preserve playback when toggled', async ({ page }) => {
  const videoId = 'M7lc1UVf-VE';
  await mockYoutube(page);
  await demo(page);
  await page.getByRole('button', { name: 'YouTube挿入' }).click();
  await page.getByLabel('YouTube URL').fill(`https://youtu.be/${videoId}`);
  await page.getByRole('button', { name: 'このページに追加' }).click();

  const box = page.getByTestId('video-box');
  const iframe = box.getByTitle('YouTube動画', { exact: true });
  const play = box.getByRole('button', { name: '動画をページ内で再生', exact: true });
  const hide = page.getByRole('button', { name: 'YouTubeの操作バーを隠す', exact: true });
  const pause = page.getByRole('button', { name: '動画を一時停止', exact: true });
  const resume = page.getByRole('button', { name: '動画を再生', exact: true });
  const mockProgress = (time: number, volume: number) =>
    iframe.evaluate(
      (frame, detail) => frame.dispatchEvent(new CustomEvent('mock-progress', { detail })),
      {
        time,
        volume,
      },
    );
  const calls = async () => JSON.parse((await iframe.getAttribute('data-mock-calls')) ?? '[]');

  await play.click();
  await expect(box).toHaveAttribute('data-player-state', '1');
  await expect(iframe).toHaveAttribute('data-mock-controls', '1');
  await expect(hide).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: '動画のミュートを解除', exact: true }).click();
  await page.getByRole('button', { name: '繰り返し再生', exact: true }).click();
  await mockProgress(13.25, 37);

  await hide.click();
  await expect(hide).toHaveAttribute('aria-pressed', 'true');
  await expect(hide).toHaveAttribute('title', 'YouTubeの操作バーを表示');
  await expect(iframe).toHaveAttribute('data-mock-instance', '2');
  await expect(iframe).toHaveAttribute('data-mock-controls', '0');
  await expect(box).toHaveAttribute('data-player-state', '1');
  expect(await calls()).toEqual(
    expect.arrayContaining([['load', videoId, 13.25], ['volume', 37], 'unmute']),
  );

  await iframe.dispatchEvent('mock-ended');
  await expect
    .poll(async () => (await calls()).slice(-2))
    .toEqual([['seek', 0, true], 'play:audible']);
  await expect(iframe).toHaveAttribute('data-mock-instance', '2');
  await expect(iframe).toHaveAttribute('data-mock-controls', '0');

  await mockProgress(4.5, 37);
  await pause.click();
  await expect(box).toHaveAttribute('data-player-state', '2');
  await resume.click();
  await expect(box).toHaveAttribute('data-player-state', '1');
  await pause.click();
  await expect(box).toHaveAttribute('data-player-state', '2');
  await hide.click();
  await expect(hide).toHaveAttribute('aria-pressed', 'false');
  await expect(iframe).toHaveAttribute('data-mock-instance', '3');
  await expect(iframe).toHaveAttribute('data-mock-controls', '1');
  await expect(box).toHaveAttribute('data-player-state', '5');
  expect(await calls()).toEqual(
    expect.arrayContaining([['cue', videoId, 4.5], ['volume', 37], 'unmute']),
  );
  expect(await calls()).not.toContain('play:audible');
  await expect
    .poll(async () => (await stored(page))[0]?.pages[0].videos[0]?.hideControls)
    .toBe(false);

  await page.reload();
  await play.click();
  await expect(iframe).toHaveAttribute('data-mock-controls', '1');
  await expect(hide).toHaveAttribute('aria-pressed', 'false');
  await hide.click();
  await expect
    .poll(async () => (await stored(page))[0]?.pages[0].videos[0]?.hideControls)
    .toBe(true);
  await page.reload();
  await play.click();
  await expect(iframe).toHaveAttribute('data-mock-controls', '0');
  await expect(hide).toHaveAttribute('aria-pressed', 'true');
});

test('finger taps outside a video keep playback running in normal and fullscreen views', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 1024, height: 768 },
    deviceScaleFactor: 2,
    hasTouch: true,
  });
  try {
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
    });
    const page = await context.newPage();
    await mockYoutube(page);
    await demo(page);
    await page.getByRole('button', { name: 'YouTube挿入' }).click();
    await page.getByLabel('YouTube URL').fill('https://youtu.be/M7lc1UVf-VE');
    await page.getByRole('button', { name: 'このページに追加' }).click();
    await page.getByLabel('入力設定', { exact: true }).click();
    await page.getByLabel('指でも筆記する').check();
    await page.getByLabel('入力設定', { exact: true }).click();
    const box = page.getByTestId('video-box');
    const play = box.getByRole('button', { name: '動画をページ内で再生', exact: true });
    const thumb = box.getByRole('button', { name: 'サムネイルを選択', exact: true });
    const ribbon = page.locator('.stage-video-controls .video-handle');
    const iframe = box.getByTitle('YouTube動画', { exact: true });
    const startup = JSON.stringify(['mute', 'play:muted']);
    await play.tap();
    await expect(iframe).toHaveAttribute('data-mock-calls', startup);
    await iframe.evaluate((frame) => frame.setAttribute('data-instance', 'original'));
    const tapOutside = async () => {
      const bounds = (await box.boundingBox())!;
      await page.touchscreen.tap(
        Math.round(bounds.x + bounds.width / 2),
        Math.round(bounds.y + bounds.height + 35),
      );
      await expect(iframe).toHaveAttribute('data-instance', 'original');
      await expect(iframe).toHaveAttribute('data-mock-calls', startup);
      await expect(ribbon).toHaveCount(0);
    };
    await tapOutside();

    await page.getByRole('button', { name: '全画面表示', exact: true }).tap();
    await expect(page.getByRole('button', { name: '全画面表示を終了', exact: true })).toBeVisible();
    await tapOutside();

    await page.getByTitle('動画を閉じる', { exact: true }).tap();
    await expect(iframe).toHaveCount(0);
    await expect(ribbon).toHaveCount(0);
    await play.tap();
    await expect(iframe).toHaveAttribute('data-mock-calls', startup);
    await page.getByTitle('動画を閉じる', { exact: true }).tap();
    await expect(iframe).toHaveCount(0);
    await expect(ribbon).toHaveCount(0);
    await thumb.tap({ position: { x: 5, y: 5 } });
    await expect(ribbon).toBeVisible();
    await expect.poll(async () => (await stored(page))[0].pages[0].strokes).toHaveLength(0);
  } finally {
    await context.close();
  }
});

test('slow YouTube startup gives a retry without covering or moving the embedded player', async ({
  page,
}) => {
  await mockYoutube(page, { stallFirstPlayer: true });
  await demo(page);
  await page.getByRole('button', { name: 'YouTube挿入' }).click();
  await page.getByLabel('YouTube URL').fill('https://youtu.be/M7lc1UVf-VE');
  await page.getByRole('button', { name: 'このページに追加' }).click();
  await page.clock.install();

  const box = page.getByTestId('video-box');
  const iframe = box.locator('iframe');
  const slow = page.getByText('動画の読み込みに時間がかかっています。', { exact: false });
  const retry = page.getByRole('button', { name: '再読み込み', exact: true });
  const openYoutube = page.getByRole('link', { name: 'YouTubeで開く', exact: true });
  await box.getByRole('button', { name: '動画をページ内で再生', exact: true }).click();
  await expect(iframe).toHaveAttribute('data-mock-instance', '1');
  await expect(iframe).toHaveAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
  await expect(iframe).toHaveAttribute('allow', /\bautoplay\b/);
  await expect(retry).toBeHidden();
  await expect(slow).toBeHidden();
  await page.clock.fastForward(6000);
  await expect(slow).toBeVisible();
  await expect(retry).toBeVisible();
  await expect(openYoutube).toHaveAttribute('href', 'https://www.youtube.com/watch?v=M7lc1UVf-VE');
  const [messageBounds, frameBounds] = await Promise.all([
    page.locator('.video-status').boundingBox(),
    iframe.boundingBox(),
  ]);
  expect(
    messageBounds!.y >= frameBounds!.y + frameBounds!.height ||
      messageBounds!.y + messageBounds!.height <= frameBounds!.y,
  ).toBe(true);

  const zoom = page.getByLabel('表示倍率', { exact: true });
  await zoom.selectOption('10');
  await expect(
    page.locator('.toolbar-video-actions').getByRole('button', { name: '再読み込み' }),
  ).toBeVisible();
  await zoom.selectOption('1');
  await page.clock.fastForward(13000);
  await expect(page.getByRole('alert')).toContainText('YouTubeプレーヤーから応答がありません。');
  await retry.click();
  await expect(iframe).toHaveAttribute('data-mock-instance', '2');
  await expect(box).toHaveAttribute('data-player-state', '1');
  await expect(slow).toBeHidden();
  await expect(retry).toBeHidden();
});

test('a YouTube API load failure can be retried from the handout', async ({ page }) => {
  let fail = true;
  await mockYoutube(page, { failApi: () => fail });
  await demo(page);
  await page.getByRole('button', { name: 'YouTube挿入' }).click();
  await page.getByLabel('YouTube URL').fill('https://youtu.be/M7lc1UVf-VE');
  await page.getByRole('button', { name: 'このページに追加' }).click();

  const box = page.getByTestId('video-box');
  const retry = page.getByRole('button', { name: '再読み込み', exact: true });
  await box.getByRole('button', { name: '動画をページ内で再生', exact: true }).click();
  await expect(retry).toBeVisible();
  await expect(page.getByRole('link', { name: 'YouTubeで開く', exact: true })).toBeVisible();
  fail = false;
  await retry.click();
  await expect(box).toHaveAttribute('data-player-state', '1');
  await expect(retry).toBeHidden();
});

test('autoplay blocked by the browser offers native playback and a YouTube link', async ({
  page,
}) => {
  await mockYoutube(page, { blockAutoplay: true });
  await demo(page);
  await page.getByRole('button', { name: 'YouTube挿入' }).click();
  await page.getByLabel('YouTube URL').fill('https://youtu.be/M7lc1UVf-VE');
  await page.getByRole('button', { name: 'このページに追加' }).click();

  const box = page.getByTestId('video-box');
  const iframe = box.getByTitle('YouTube動画', { exact: true });
  const play = box.getByRole('button', { name: '動画をページ内で再生', exact: true });
  const blocked = page.getByText('自動再生が止められました', { exact: false });
  await play.click();
  await expect(blocked).toBeVisible();
  await expect(page.getByRole('link', { name: 'YouTubeで開く', exact: true })).toHaveAttribute(
    'href',
    'https://www.youtube.com/watch?v=M7lc1UVf-VE',
  );
  await expect(iframe).toHaveAttribute('data-mock-controls', '1');
  await iframe.dispatchEvent('mock-playing');
  await expect(box).toHaveAttribute('data-player-state', '1');
  await expect(blocked).toBeHidden();
  await expect(iframe).toHaveAttribute('data-mock-instance', '1');

  await page.getByRole('button', { name: 'YouTubeの操作バーを隠す', exact: true }).click();
  await expect(iframe).toHaveAttribute('data-mock-controls', '0');
  await page.getByTitle('動画を閉じる', { exact: true }).click();
  await play.click();
  await expect(blocked).toBeVisible();
  const nativePlay = page.getByRole('button', { name: '動画内の再生ボタンを表示', exact: true });
  await nativePlay.click();
  await expect(iframe).toHaveAttribute('data-mock-controls', '1');
  await expect(nativePlay).toBeHidden();
  await iframe.dispatchEvent('mock-playing');
  await expect(box).toHaveAttribute('data-player-state', '1');
  await expect(blocked).toBeHidden();
});

test('collapsed videos retain their placement and play silently until the player responds', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await mockYoutube(page, { stallFirstPlayer: true });
  await demo(page);
  await page.getByRole('button', { name: 'YouTube挿入' }).click();
  await page.getByLabel('YouTube URL').fill('https://www.youtube.com/shorts/M7lc1UVf-VE');
  await page.getByRole('button', { name: 'このページに追加' }).click();
  const box = page.getByTestId('video-box');
  const select = box.getByRole('button', { name: 'サムネイルを選択', exact: true });
  const play = box.getByRole('button', { name: '動画をページ内で再生' });
  const thumbnail = box.locator('img');
  const fold = page.getByTitle('動画を折りたたむ', { exact: true });
  const unfold = page.getByTitle('折りたたみを解除', { exact: true });
  const savedVideos = async () => (await stored(page))[0]?.pages[0].videos;
  await expect.poll(savedVideos).toHaveLength(1);
  const [original] = await savedVideos();
  await expect(fold).toHaveCount(0);
  await select.click({ position: { x: 4, y: 4 } });
  const unfolded = (await box.boundingBox())!;
  await fold.click();
  await expect(thumbnail).toHaveCount(0);
  await expect(page.getByTitle('動画のサイズ変更')).toBeHidden();
  const folded = (await select.boundingBox())!;
  expect(folded.width).toBeCloseTo(44, 0);
  expect(folded.height).toBeCloseTo(44, 0);
  expect(folded.x).toBeCloseTo(unfolded.x, 0);
  expect(folded.y).toBeCloseTo(unfolded.y, 0);
  await unfold.click();
  await expect(thumbnail).toHaveCount(1);
  expect((await box.boundingBox())!.height).toBeCloseTo(unfolded.height, 0);
  await fold.click();
  await expect.poll(savedVideos).toEqual([{ ...original, collapsed: true }]);

  await page.reload();
  await expect(select).toBeVisible();
  await expect(thumbnail).toHaveCount(0);
  await page.getByRole('button', { name: '全画面表示', exact: true }).click();
  const pageAnchor = () => box.evaluate((el) => [el.style.left, el.style.top]);
  const anchorBeforePlay = await pageAnchor();
  const marker = (await select.boundingBox())!;
  await expect(unfold).toHaveCount(0);
  await play.click();
  const iframe = box.locator('iframe');
  await expect(iframe).toHaveAttribute('data-mock-instance', '1');
  await expect(box.getByText('YouTubeに接続中…', { exact: true })).toHaveCount(0);
  const player = (await box.boundingBox())!;
  expect(player.width / player.height).toBeCloseTo(9 / 16);
  expect(player.height).toBeGreaterThan(marker.height);
  expect(await pageAnchor()).toEqual(anchorBeforePlay);
  await iframe.dispatchEvent('mock-error');
  await expect(page.getByRole('alert')).toContainText(
    'この動画は埋め込み再生が許可されていません。',
  );
  await expect(page.getByRole('link', { name: 'YouTubeで開く' })).toHaveAttribute(
    'href',
    'https://www.youtube.com/watch?v=M7lc1UVf-VE',
  );
  await expect(page.getByRole('button', { name: '再読み込み', exact: true })).toBeHidden();
  await page.getByTitle('動画を閉じる', { exact: true }).click();
  await expect(select).toBeVisible();
  await expect(thumbnail).toHaveCount(0);
  expect((await select.boundingBox())!.width).toBeCloseTo(44, 0);
  await select.click({ position: { x: 4, y: 4 } });
  await expect(unfold).toBeVisible();
});

test('update check handles latest, offline and a saved reload without losing notes', async ({
  page,
}) => {
  await demo(page);
  const manifest = await (await page.request.get('/version.json')).json();
  let mode = 'latest';
  await page.route('**/version.json?*', (route) =>
    mode === 'offline'
      ? route.abort()
      : route.fulfill({
          json: { ...manifest, version: mode === 'latest' ? manifest.version : 'test-new-release' },
        }),
  );
  await page.getByRole('button', { name: '更新確認', exact: true }).click();
  await expect(page.getByRole('heading', { name: '最新版を利用しています' })).toBeVisible();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  mode = 'offline';
  await page.getByRole('button', { name: '更新確認', exact: true }).click();
  await expect(page.getByText(/更新を確認できませんでした/)).toBeVisible();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  const r = (await page.getByTestId('pdf-page').boundingBox())!;
  await page.mouse.move(r.x + r.width * 0.2, r.y + r.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width * 0.4, r.y + r.height * 0.5, { steps: 5 });
  await page.mouse.up();
  mode = 'new';
  await page.getByRole('button', { name: '更新確認', exact: true }).click();
  await expect(page.getByRole('heading', { name: '新しいバージョンがあります' })).toBeVisible();
  await page.getByRole('button', { name: '保存して更新', exact: true }).click();
  await expect(page).toHaveURL(/v=test-new-release/);
  await expect(page.getByTestId('pdf-page')).toBeVisible();
  expect((await stored(page))[0].pages[0].strokes).toHaveLength(1);
  await page.getByRole('button', { name: 'ライブラリに戻る', exact: true }).click();
  await expect(page.getByRole('button', { name: '更新確認', exact: true })).toBeVisible();
});

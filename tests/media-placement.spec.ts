import { expect, test, type Locator, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import type { Project } from '../src/model';

test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true });

async function openSample(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'まずは3ページのサンプルで試す' }).click();
  await expect(page.getByTestId('pdf-page')).toBeVisible();
}

async function openMediaPicker(page: Page) {
  await page.locator('.insert-page-menu > summary').click();
  await page.getByRole('button', { name: '画像・PDFページを配置', exact: true }).click();
  return page.getByRole('dialog', { name: '画像・PDFページを配置', exact: true });
}

async function choosePdf(picker: Locator, sizes: Array<[number, number]>) {
  const document = await PDFDocument.create();
  sizes.forEach((size, index) => document.addPage(size).drawText(`Attachment page ${index + 1}`));
  await picker.getByLabel('画像またはPDF', { exact: true }).setInputFiles({
    name: '素材.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(await document.save()),
  });
}

async function storedProject(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('lectern');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<Project>((resolve, reject) => {
        const request = db.transaction('projects').objectStore('projects').getAll();
        request.onsuccess = () => resolve(request.result[0]);
        request.onerror = () => reject(request.error);
      });
    } finally {
      db.close();
    }
  });
}

async function expectImageLoaded(image: Locator) {
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
    .toBeGreaterThan(0);
}

async function drag(page: Page, handle: Locator, dx: number, dy: number) {
  const rect = (await handle.boundingBox())!;
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  await page.mouse.up();
}

async function expectFocusReady(page: Page) {
  const canvas = page.locator('.canvas-area');
  const focus = canvas.getByTestId('media-focus');
  const viewport = focus.locator('.media-focus-viewport');
  await expect(focus).toHaveAttribute('data-phase', 'open');
  await expect(viewport).toHaveAttribute('data-ready', 'true');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const canvasBounds = await canvas.boundingBox();
  expect(await focus.boundingBox()).toEqual(canvasBounds);
  expect(await viewport.boundingBox()).toEqual(canvasBounds);
  await expect(page.locator('.toolbar')).toBeVisible();
  return focus;
}

function stageBackground(locator: Locator) {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return [style.backgroundColor, style.backgroundImage, style.backgroundSize];
  });
}

async function swipeFinger(
  stage: Locator,
  delta: { x: number; y: number },
  input: 'pointer' | 'touch',
) {
  await stage.evaluate(
    (element: HTMLElement, { delta, input }) => {
      const box = element.getBoundingClientRect();
      const x = box.x + box.width / 2;
      const y = box.y + box.height * 0.4;
      const send = (phase: 'start' | 'move' | 'end', fraction: number) => {
        const contact = { clientX: x + delta.x * fraction, clientY: y + delta.y * fraction };
        if (input === 'pointer') {
          const name =
            phase === 'start' ? 'pointerdown' : phase === 'end' ? 'pointerup' : 'pointermove';
          element.dispatchEvent(
            new PointerEvent(name, {
              ...contact,
              bubbles: true,
              cancelable: true,
              pointerId: 9,
              pointerType: 'touch',
              isPrimary: true,
              buttons: phase === 'end' ? 0 : 1,
            }),
          );
        } else {
          const touch = { ...contact, identifier: 9 };
          const event = new Event(`touch${phase}`, { bubbles: true, cancelable: true });
          Object.defineProperties(event, {
            touches: { value: phase === 'end' ? [] : [touch] },
            changedTouches: { value: [touch] },
          });
          element.dispatchEvent(event);
        }
      };
      // Synthetic events have no active native pointer to capture.
      const capture = element.setPointerCapture;
      element.setPointerCapture = () => {};
      try {
        send('start', 0);
        send('move', 0.5);
        send('move', 1);
        send('end', 1);
      } finally {
        element.setPointerCapture = capture;
      }
    },
    { delta, input },
  );
}

async function setPenStyle(page: Page, preset: number, width: number) {
  const toolbar = page.locator('.toolbar');
  const swatch = toolbar.getByRole('button', {
    name: `ペンのカラープリセット${preset}`,
    exact: true,
  });
  const slider = toolbar.getByRole('slider', { name: 'ペンの太さを調整', exact: true });
  await swatch.tap();
  await expect(swatch).toHaveAttribute('aria-pressed', 'true');
  await slider.fill(String(width));
  await expect(slider).toHaveValue(String(width));
  const color = await toolbar.getByLabel('ペンの色', { exact: true }).inputValue();
  return { swatch, slider, style: { tool: 'pen', color, width } };
}

async function pauseZoomAnimation(page: Page) {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args);
      if (this.classList.contains('media-focus-zoom-layer')) animation.pause();
      return animation;
    };
  });
}

async function finishZoomAnimation(focus: Locator) {
  const layer = focus.locator('.media-focus-zoom-layer');
  await expect.poll(() => layer.evaluate((element) => element.getAnimations().length)).toBe(1);
  return layer.evaluate((element) => {
    const [animation] = element.getAnimations();
    const duration = animation.effect?.getComputedTiming().duration;
    if (typeof duration !== 'number' || duration <= 0) throw new Error('Expected animated zoom');
    const measure = (time: number) => {
      animation.currentTime = time;
      const { width, height, left, top } = element.getBoundingClientRect();
      return { width, height, left, top };
    };
    const first = measure(0);
    const middle = measure(duration / 2);
    const last = measure(duration);
    animation.finish();
    return { first, middle, last };
  });
}

async function writePencilLine(focus: Locator) {
  await focus.getByTestId('stage').evaluate((stage) => {
    const target = stage as HTMLElement;
    const paper = target.querySelector('[data-testid="pdf-page"]')!.getBoundingClientRect();
    const pen = (type: string, fraction: number, touching: boolean) =>
      target.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          pointerId: 81,
          pointerType: 'pen',
          isPrimary: true,
          button: 0,
          buttons: touching ? 1 : 0,
          pressure: touching ? 0.5 : 0,
          clientX: paper.left + paper.width * fraction,
          clientY: paper.top + paper.height * 0.56,
        }),
      );
    // Synthetic events have no active native pointer to capture.
    const capture = target.setPointerCapture;
    target.setPointerCapture = () => {};
    try {
      pen('pointerdown', 0.25, true);
      for (let step = 1; step <= 10; step++) pen('pointermove', 0.25 + step * 0.05, true);
      pen('pointerup', 0.75, false);
    } finally {
      target.setPointerCapture = capture;
    }
  });
}

async function expectFocusedInk(focus: Locator, visible = true) {
  await expect
    .poll(() =>
      focus.getByTestId('ink-canvas').evaluate((canvas: HTMLCanvasElement) => {
        const paper = canvas.parentElement!.querySelector('[data-testid="pdf-page"]')!;
        const view = paper.getBoundingClientRect();
        const area = canvas.getBoundingClientRect();
        const x = Math.round(
          ((view.left + view.width / 2 - area.left) / area.width) * canvas.width,
        );
        const y = Math.round(
          ((view.top + view.height * 0.56 - area.top) / area.height) * canvas.height,
        );
        const pixels = canvas.getContext('2d')!.getImageData(x - 3, y - 3, 7, 7).data;
        return pixels.some((value, index) => index % 4 === 3 && value > 30);
      }),
    )
    .toBe(visible);
}

test('a PNG zooms directly from its thumbnail and keeps Pencil notes through returning, editing and reload', async ({
  page,
}) => {
  await openSample(page);
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 120;
    canvas.height = 60;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#5e3fbb';
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL().split(',')[1];
  });
  const picker = await openMediaPicker(page);
  await picker.getByLabel('画像またはPDF', { exact: true }).setInputFiles({
    name: '講義の図.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  });
  await picker.getByRole('button', { name: 'このページに配置', exact: true }).click();
  const card = page.locator('.stack-video-board').getByTestId('media-box');
  await expectImageLoaded(card.locator('img'));
  const before = (await storedProject(page)).pages[0].media![0];
  await page.getByLabel('表示倍率').selectOption('1.5');
  const originalView = await card.boundingBox();
  const originalCanvas = await page.locator('.canvas-area').boundingBox();
  const originalBackground = await stageBackground(page.getByTestId('stage'));
  const thumbnail = card.getByRole('button', { name: '画像を拡大', exact: true });
  const origin = (await thumbnail.boundingBox())!;
  await pauseZoomAnimation(page);
  await thumbnail.tap();
  const focus = page.getByTestId('media-focus');
  await expect(focus).toHaveAttribute('data-phase', 'opening');
  expect(await stageBackground(focus.locator('.media-focus-matte'))).toEqual(originalBackground);
  const expansion = await finishZoomAnimation(focus);
  expect(expansion.first.left).toBeCloseTo(origin.x, 0);
  expect(expansion.first.top).toBeCloseTo(origin.y, 0);
  expect(expansion.first.width).toBeCloseTo(origin.width, 0);
  expect(expansion.middle.width).toBeGreaterThan(expansion.first.width);
  expect(expansion.last.width).toBeGreaterThan(expansion.middle.width);
  await expectFocusReady(page);
  expect(await focus.boundingBox()).toEqual(originalCanvas);
  const focusStage = focus.getByTestId('stage');
  expect(await stageBackground(focusStage)).toEqual(originalBackground);

  const pen = await setPenStyle(page, 2, 8.4);
  await writePencilLine(focus);
  await expectFocusedInk(focus);
  const attachmentStrokes = async () =>
    (await storedProject(page)).pages[0].media?.[0].ink?.strokes;
  // Wait for the first autosave so touch Undo runs after Pencil's palm rejection interval.
  await expect.poll(async () => (await attachmentStrokes())?.length).toBe(1);
  const toolbar = page.locator('.toolbar');
  await toolbar.getByRole('button', { name: '元に戻す', exact: true }).tap();
  await expectFocusedInk(focus, false);
  await expect.poll(async () => (await attachmentStrokes())?.length).toBe(0);
  await toolbar.getByRole('button', { name: 'やり直す', exact: true }).tap();
  await expectFocusedInk(focus);
  await expect.poll(async () => (await attachmentStrokes())?.length).toBe(1);
  const ink = (await storedProject(page)).pages[0].media![0].ink!;
  expect(ink.strokes[0]).toMatchObject(pen.style);
  expect(ink.strokes[0].points[0].x / ink.width).toBeCloseTo(0.25, 2);
  expect(ink.strokes[0].points[0].y / ink.height).toBeCloseTo(0.56, 2);

  const back = focus.getByRole('button', { name: '元のページに戻る', exact: true });
  await swipeFinger(focusStage, { x: 0, y: 135 }, 'pointer');
  await expect(focus).toHaveAttribute('data-phase', 'closing');
  const contraction = await finishZoomAnimation(focus);
  expect(contraction.first.width).toBeGreaterThan(contraction.middle.width);
  expect(contraction.middle.width).toBeGreaterThan(contraction.last.width);
  expect(contraction.last.width).toBeCloseTo(origin.width, 0);
  await expect(focus).toHaveCount(0);
  expect(await card.boundingBox()).toEqual(originalView);
  await expect(page.getByLabel('ページ番号')).toHaveValue('1');
  await expect(page.getByLabel('表示倍率')).toHaveValue('1.5');
  await expect(pen.swatch).toHaveAttribute('aria-pressed', 'true');
  await expect(pen.slider).toHaveValue('8.4');
  expect((await storedProject(page)).pages[0].strokes).toHaveLength(0);
  await expect(card.locator('.media-thumbnail-ink')).toBeVisible();

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await thumbnail.tap();
  await expectFocusReady(page);
  await expectFocusedInk(focus);
  await back.click();
  await expect(focus).toHaveCount(0);

  await card.getByRole('button', { name: '配置を編集', exact: true }).click();
  const controls = page.getByRole('group', { name: '配置の編集', exact: true });
  const move = controls.getByRole('button', { name: '配置を移動', exact: true });
  const resize = controls.getByRole('button', { name: '配置のサイズ変更', exact: true });
  const resizeRect = (await resize.boundingBox())!;
  expect(resizeRect.width).toBeGreaterThanOrEqual(44);
  expect(resizeRect.y + resizeRect.height / 2).toBeCloseTo(origin.y + origin.height, 0);
  await drag(page, move, 54, 26);
  await drag(page, resize, 42, 22);
  await expect
    .poll(async () => (await storedProject(page)).pages[0].media![0].width)
    .toBeGreaterThan(before.width);
  const after = (await storedProject(page)).pages[0].media![0];
  expect(after.x).toBeGreaterThan(before.x);
  expect(after.y).toBeGreaterThan(before.y);
  expect(after.width / after.height).toBeCloseTo(before.width / before.height, 5);
  expect(after.ink).toEqual(ink);

  await page.reload();
  await expectImageLoaded(card.locator('img'));
  expect((await storedProject(page)).pages[0].media![0]).toEqual(after);
  await thumbnail.tap();
  await expectFocusReady(page);
  await expectFocusedInk(focus);
  await back.click();
  await expect(focus).toHaveCount(0);
  await card.getByRole('button', { name: '配置を編集', exact: true }).click();
  await controls.getByRole('button', { name: '配置を削除', exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect.poll(async () => (await storedProject(page)).pages[0].media?.length ?? 0).toBe(0);
  await page.getByRole('button', { name: '元に戻す', exact: true }).click();
  await expectImageLoaded(card.locator('img'));
});

test('a selected landscape PDF page keeps its Pencil notes separate in both lecture display modes', async ({
  page,
}) => {
  await openSample(page);
  await page.getByRole('button', { name: '次のページ', exact: true }).click();
  await expect(page.getByLabel('ページ番号')).toHaveValue('2');
  const picker = await openMediaPicker(page);
  await choosePdf(picker, [
    [400, 600],
    [600, 300],
  ]);
  await picker.getByRole('checkbox', { name: '1ページ目', exact: true }).uncheck();
  await picker.getByRole('checkbox', { name: '2ページ目', exact: true }).check();
  await picker.getByRole('button', { name: 'このページに配置', exact: true }).click();
  const card = page.locator('.stack-video-board').getByTestId('media-box');
  const thumbnail = card.locator('img');
  await expectImageLoaded(thumbnail);
  expect(
    await thumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth / image.naturalHeight),
  ).toBeCloseTo(2, 1);
  const project = await storedProject(page);
  expect(project.pages).toHaveLength(3);
  expect(project.pages[0].media ?? []).toHaveLength(0);
  expect(project.pages[1].media).toEqual([
    expect.objectContaining({ kind: 'pdf', name: '素材.pdf・2ページ' }),
  ]);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await card.getByRole('button', { name: 'PDFページを拡大', exact: true }).tap();
  const focus = await expectFocusReady(page);
  const paper = focus.getByTestId('pdf-page');
  const fitted = (await paper.boundingBox())!;
  expect(fitted.width / fitted.height).toBeCloseTo(2, 2);
  const pen = await setPenStyle(page, 3, 5.6);
  await writePencilLine(focus);
  await expectFocusedInk(focus);
  await expect
    .poll(async () => (await storedProject(page)).pages[1].media?.[0].ink?.strokes.length)
    .toBe(1);
  const ink = (await storedProject(page)).pages[1].media![0].ink!;
  expect(ink.strokes[0]).toMatchObject(pen.style);
  expect(ink.width / ink.height).toBeCloseTo(2, 2);
  expect((await storedProject(page)).pages[1].strokes).toHaveLength(0);
  const back = focus.getByRole('button', { name: '元のページに戻る', exact: true });
  const focusStage = focus.getByTestId('stage');
  const canvas = (await focusStage.boundingBox())!;
  const center = { clientX: canvas.x + canvas.width / 2, clientY: canvas.y + canvas.height / 2 };
  await focusStage.dispatchEvent('wheel', { ...center, deltaY: -600, ctrlKey: true });
  await expect
    .poll(async () => (await paper.boundingBox())!.width)
    .toBeGreaterThan(fitted.width * 2);
  const zoomed = (await paper.boundingBox())!;
  await swipeFinger(focusStage, { x: 0, y: 135 }, 'touch');
  await expect(focus).toHaveAttribute('data-phase', 'open');
  await expect.poll(async () => (await paper.boundingBox())!.y).toBeGreaterThan(zoomed.y + 50);
  await focusStage.dispatchEvent('wheel', { ...center, deltaY: 600, ctrlKey: true });
  await expect.poll(async () => (await paper.boundingBox())!.width).toBeCloseTo(fitted.width, 0);
  await swipeFinger(focusStage, { x: 0, y: -135 }, 'touch');
  await expect(focus).toHaveAttribute('data-phase', 'open');
  await swipeFinger(focusStage, { x: 0, y: 135 }, 'touch');
  await expect(focus).toHaveCount(0);
  await expect(page.getByLabel('ページ番号')).toHaveValue('2');
  await expect(pen.swatch).toHaveAttribute('aria-pressed', 'true');
  await expect(pen.slider).toHaveValue('5.6');

  await page.getByRole('button', { name: '前のページ', exact: true }).click();
  await expect(page.getByLabel('ページ番号')).toHaveValue('1');
  await expect(card).toHaveCount(1);
  await page.getByRole('button', { name: '次のページ', exact: true }).click();
  await expect(page.getByLabel('ページ番号')).toHaveValue('2');
  await page.getByLabel('ページ表示').selectOption('single');
  const singleCard = page.getByTestId('pdf-page').getByTestId('media-box');
  await expectImageLoaded(singleCard.locator('img'));
  await singleCard.getByRole('button', { name: 'PDFページを拡大', exact: true }).tap();
  await expectFocusReady(page);
  await expectFocusedInk(focus);
  await back.click();
  await expect(focus).toHaveCount(0);
  await page.reload();
  await expectImageLoaded(singleCard.locator('img'));
  expect((await storedProject(page)).pages[1].media![0].ink).toEqual(ink);
  await singleCard.getByRole('button', { name: 'PDFページを拡大', exact: true }).tap();
  await expectFocusReady(page);
  await expectFocusedInk(focus);
});

test('selected nonadjacent PDF pages turn in source order and keep separate Pencil notes', async ({
  page,
}) => {
  await openSample(page);
  await page.getByRole('button', { name: '次のページ', exact: true }).click();
  await expect(page.getByLabel('ページ番号')).toHaveValue('2');
  await page.getByLabel('表示倍率').selectOption('1.5');
  const picker = await openMediaPicker(page);
  const sizes: [number, number][] = [
    [400, 600],
    [450, 450],
    [600, 300],
  ];
  await choosePdf(picker, sizes);
  const choices = picker.locator('.media-choice-thumbnail');
  await expect(choices).toHaveCount(sizes.length);
  for (const [index, [width, height]] of sizes.entries()) {
    const tile = choices.nth(index);
    const image = tile.locator('img');
    await expectImageLoaded(image);
    expect(
      await image.evaluate(
        (element: HTMLImageElement) => element.naturalWidth / element.naturalHeight,
      ),
    ).toBeCloseTo(width / height, 1);

    const checkbox = tile.getByRole('checkbox', { name: `${index + 1}ページ目`, exact: true });
    const frame = (await tile.boundingBox())!;
    const check = (await checkbox.boundingBox())!;
    expect(check.x).toBeGreaterThanOrEqual(frame.x);
    expect(check.y).toBeGreaterThanOrEqual(frame.y);
    expect(check.x - frame.x).toBeLessThanOrEqual(20);
    expect(check.y - frame.y).toBeLessThanOrEqual(20);
    expect(check.x + check.width).toBeLessThanOrEqual(frame.x + frame.width);
    expect(check.y + check.height).toBeLessThanOrEqual(frame.y + frame.height);
  }

  const first = picker.getByRole('checkbox', { name: '1ページ目', exact: true });
  const last = picker.getByRole('checkbox', { name: '3ページ目', exact: true });
  await first.uncheck();
  await last.tap();
  await expect(last).toBeChecked();
  await first.click();
  await expect(first).toBeChecked();
  await expect(picker.getByRole('checkbox', { name: '2ページ目', exact: true })).not.toBeChecked();
  await picker.getByRole('button', { name: 'このページに配置', exact: true }).click();

  const card = page.locator('.stack-video-board').getByTestId('media-box');
  await expect(card).toHaveCount(1);
  await expectImageLoaded(card.locator('img'));
  const thumbnail = card.getByRole('button', { name: 'PDFページを拡大', exact: true });
  const original = await thumbnail.boundingBox();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await thumbnail.tap();
  const focus = await expectFocusReady(page);
  const stage = focus.getByTestId('stage');
  const paper = focus.getByTestId('pdf-page');
  const counter = focus.getByLabel('添付PDFのページ', { exact: true });
  const previous = focus.getByRole('button', { name: '前の添付ページ', exact: true });
  const next = focus.getByRole('button', { name: '次の添付ページ', exact: true });
  const paperRatio = async () => {
    const bounds = await paper.boundingBox();
    return bounds && bounds.width / bounds.height;
  };
  await expect(counter).toHaveText('1 / 2');
  await expect(previous).toBeDisabled();
  await expect.poll(paperRatio).toBeCloseTo(400 / 600, 2);
  const firstPen = await setPenStyle(page, 2, 6.4);
  await writePencilLine(focus);
  await expectFocusedInk(focus);

  await next.click();
  await expect(counter).toHaveText('2 / 2');
  await expect(next).toBeDisabled();
  await expectFocusReady(page);
  await expect.poll(paperRatio).toBeCloseTo(2, 2);
  await expectFocusedInk(focus, false);
  const lastPen = await setPenStyle(page, 3, 4.8);
  await writePencilLine(focus);
  await expectFocusedInk(focus);
  await expect
    .poll(async () => (await storedProject(page)).pages[1].media?.[0])
    .toMatchObject({
      kind: 'pdf',
      sourcePage: 1,
      pageCount: 2,
      ink: { width: 400, height: 600, strokes: [expect.objectContaining(firstPen.style)] },
      pageInks: {
        2: { width: 600, height: 300, strokes: [expect.objectContaining(lastPen.style)] },
      },
    });

  await swipeFinger(stage, { x: 145, y: 0 }, 'touch');
  await expect(counter).toHaveText('1 / 2');
  await expectFocusReady(page);
  await expectFocusedInk(focus);
  await swipeFinger(stage, { x: -145, y: 0 }, 'pointer');
  await expect(counter).toHaveText('2 / 2');
  await expectFocusReady(page);
  await expectFocusedInk(focus);
  await swipeFinger(stage, { x: 0, y: 135 }, 'touch');
  await expect(focus).toHaveCount(0);
  await expect(page.getByLabel('ページ番号')).toHaveValue('2');
  await expect(page.getByLabel('表示倍率')).toHaveValue('1.5');
  expect(await thumbnail.boundingBox()).toEqual(original);
  expect((await storedProject(page)).pages[1].strokes).toEqual([]);

  await page.reload();
  await expectImageLoaded(card.locator('img'));
  await thumbnail.tap();
  await expectFocusReady(page);
  await expect(counter).toHaveText('1 / 2');
  await expectFocusedInk(focus);
  await next.click();
  await expect(counter).toHaveText('2 / 2');
  await expectFocusReady(page);
  await expectFocusedInk(focus);
});

test('selecting all places every PDF page in one navigable attachment', async ({ page }) => {
  await openSample(page);
  const picker = await openMediaPicker(page);
  await choosePdf(picker, [
    [400, 600],
    [450, 450],
    [600, 300],
  ]);
  const insert = picker.getByRole('button', { name: 'このページに配置', exact: true });
  await picker.getByRole('button', { name: '選択を解除', exact: true }).click();
  await expect(insert).toBeDisabled();
  await picker.getByRole('button', { name: 'すべて選択', exact: true }).click();
  for (const number of [1, 2, 3]) {
    await expect(
      picker.getByRole('checkbox', { name: `${number}ページ目`, exact: true }),
    ).toBeChecked();
  }
  await insert.click();

  const card = page.locator('.stack-video-board').getByTestId('media-box');
  await expect(card).toHaveCount(1);
  await expectImageLoaded(card.locator('img'));
  await card.getByRole('button', { name: 'PDFページを拡大', exact: true }).tap();
  const focus = await expectFocusReady(page);
  const counter = focus.getByLabel('添付PDFのページ', { exact: true });
  const next = focus.getByRole('button', { name: '次の添付ページ', exact: true });
  const previous = focus.getByRole('button', { name: '前の添付ページ', exact: true });
  await expect(counter).toHaveText('1 / 3');
  await next.click();
  await expect(counter).toHaveText('2 / 3');
  const paper = focus.getByTestId('pdf-page');
  await expect
    .poll(async () => {
      const bounds = await paper.boundingBox();
      return bounds && bounds.width / bounds.height;
    })
    .toBeCloseTo(1, 2);
  await next.click();
  await expect(counter).toHaveText('3 / 3');
  await expect(next).toBeDisabled();
  await previous.click();
  await expect(counter).toHaveText('2 / 3');
});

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

test('an image opens in place and retains its moved and resized placement after reload', async ({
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
  await card.getByRole('button', { name: '画像を拡大', exact: true }).tap();
  const reader = page.getByRole('dialog', { name: '講義の図.png', exact: true });
  await expectImageLoaded(reader.locator('img'));
  await reader.getByRole('button', { name: '元のページに戻る', exact: true }).click();
  await expect(reader).toBeHidden();
  expect(await card.boundingBox()).toEqual(originalView);
  await expect(page.getByLabel('ページ番号')).toHaveValue('1');
  await expect(page.getByLabel('表示倍率')).toHaveValue('1.5');
  expect((await storedProject(page)).pages[0].strokes).toHaveLength(0);

  await card.getByRole('button', { name: '配置を編集', exact: true }).click();
  const controls = page.getByRole('group', { name: '配置の編集', exact: true });
  await drag(page, controls.getByRole('button', { name: '配置を移動', exact: true }), 54, 26);
  await drag(page, controls.getByRole('button', { name: '配置のサイズ変更', exact: true }), 42, 22);
  await expect
    .poll(async () => (await storedProject(page)).pages[0].media![0].width)
    .toBeGreaterThan(before.width);
  const after = (await storedProject(page)).pages[0].media![0];
  expect(after.x).toBeGreaterThan(before.x);
  expect(after.y).toBeGreaterThan(before.y);
  expect(after.width / after.height).toBeCloseTo(before.width / before.height, 5);

  await page.reload();
  await expectImageLoaded(card.locator('img'));
  expect((await storedProject(page)).pages[0].media![0]).toEqual(after);
  await card.getByRole('button', { name: '配置を編集', exact: true }).click();
  await controls.getByRole('button', { name: '配置を削除', exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect.poll(async () => (await storedProject(page)).pages[0].media?.length ?? 0).toBe(0);
  await page.getByRole('button', { name: '元に戻す', exact: true }).click();
  await expectImageLoaded(card.locator('img'));
});

test('a selected landscape PDF page opens from a thumbnail without adding a lecture page', async ({
  page,
}) => {
  await openSample(page);
  await page.getByRole('button', { name: '次のページ', exact: true }).click();
  await expect(page.getByLabel('ページ番号')).toHaveValue('2');
  const document = await PDFDocument.create();
  document.addPage([400, 600]).drawText('Portrait first page');
  document.addPage([600, 300]).drawText('Landscape second page');
  const picker = await openMediaPicker(page);
  await picker.getByLabel('画像またはPDF', { exact: true }).setInputFiles({
    name: '素材.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(await document.save()),
  });
  await picker.getByLabel('挿入するページ', { exact: true }).fill('2');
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

  await card.getByRole('button', { name: 'PDFページを拡大', exact: true }).tap();
  const reader = page.getByRole('dialog', { name: '素材.pdf・2ページ', exact: true });
  const fullPage = reader.locator('img');
  await expectImageLoaded(fullPage);
  expect(
    await fullPage.evaluate((image: HTMLImageElement) => image.naturalWidth / image.naturalHeight),
  ).toBeCloseTo(2, 1);
  await reader.getByRole('button', { name: '元のページに戻る', exact: true }).click();
  await expect(page.getByLabel('ページ番号')).toHaveValue('2');

  await page.getByRole('button', { name: '前のページ', exact: true }).click();
  await expect(page.getByLabel('ページ番号')).toHaveValue('1');
  await expect(card).toHaveCount(1);
  await page.getByRole('button', { name: '次のページ', exact: true }).click();
  await expect(page.getByLabel('ページ番号')).toHaveValue('2');
  await page.getByLabel('ページ表示').selectOption('single');
  await expectImageLoaded(page.getByTestId('pdf-page').getByTestId('media-box').locator('img'));
});

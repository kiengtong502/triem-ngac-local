import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { registerTestOwner, resetDb } from './helpers';

test.beforeEach(async () => resetDb());

async function seedImages(page: Page, info: TestInfo) {
  await registerTestOwner(page);
  const directory = info.outputPath('synthetic-images');
  const python = process.env.PYTHON_EXE ?? path.resolve('..', 'backend', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  execFileSync(python, ['-c', `from pathlib import Path
from PIL import Image, ImageDraw
import sys
p=Path(sys.argv[1]); p.mkdir(parents=True,exist_ok=True)
for name,size in [('horizontal',(800,360)),('portrait',(320,800)),('small',(48,24))]:
 im=Image.new('RGB',size,'white'); d=ImageDraw.Draw(im); d.rectangle((4,4,size[0]-5,size[1]-5),outline='#176B54',width=3); im.save(p/(name+'.png'))`, directory]);
  let bank = await (await page.request.post('/api/v1/banks', { data: { title: 'Synthetic image layout' } })).json();
  bank = await (await page.request.post(`/api/v1/banks/${bank.id}/chapters`, { data: { title: 'Images', bank_revision: bank.revision } })).json();
  const images = [];
  for (const name of ['horizontal', 'portrait', 'small']) {
    const response = await page.request.post(`/api/v1/banks/${bank.id}/images`, { multipart: {
      file: { name: `${name}.png`, mimeType: 'image/png', buffer: fs.readFileSync(path.join(directory, `${name}.png`)) },
    } });
    expect(response.status()).toBe(201);
    images.push({ asset_id: (await response.json()).id, alt: `Synthetic ${name}` });
  }
  const choices = [
    { id: crypto.randomUUID(), content: [], images: [images[1]] },
    { id: crypto.randomUUID(), content: [], images: [images[2]] },
  ];
  bank = await (await page.request.get(`/api/v1/banks/${bank.id}`)).json();
  const response = await page.request.post(`/api/v1/banks/${bank.id}/questions`, { data: { bank_revision: bank.revision,
    question: { id: crypto.randomUUID(), chapter_id: bank.chapters[0].id, stem: [], stem_images: images.slice(0,2), choices,
      correct_choice_id: choices[0].id, explanation: [{ text: 'Synthetic explanation' }] },
  } });
  expect(response.ok()).toBeTruthy();
  return { bank, question: await response.json() };
}

async function checkFrames(page: Page, scope: Locator) {
  const images = scope.locator('.question-images img');
  await expect(images.first()).toBeVisible();
  expect(await images.count()).toBeGreaterThan(0);
  for (const image of await images.all()) {
    await image.scrollIntoViewIfNeeded();
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0);
    expect((await page.request.get((await image.getAttribute('src'))!)).status()).toBe(200);
    const geometry = await image.evaluate((node: HTMLImageElement) => {
      const frame = node.parentElement;
      const img = node.getBoundingClientRect();
      const box = frame?.getBoundingClientRect();
      const style = frame && getComputedStyle(frame);
      return { width: img.width, height: img.height, naturalWidth: node.naturalWidth, naturalHeight: node.naturalHeight,
        frameWidth: box?.width, frameHeight: box?.height, padding: style ? parseFloat(style.paddingLeft) : 0,
        border: style ? parseFloat(style.borderLeftWidth) : 0, background: style?.backgroundColor,
        outerBackground: getComputedStyle(node.closest('.question-image')!).backgroundColor };
    });
    expect(geometry.frameWidth).toBeDefined();
    expect(geometry.padding).toBeGreaterThanOrEqual(8);
    expect(geometry.padding).toBeLessThanOrEqual(16);
    expect(geometry.background).toBe('rgb(255, 255, 255)');
    expect(Math.abs(geometry.width / geometry.height - geometry.naturalWidth / geometry.naturalHeight)).toBeLessThan(0.03);
    expect(geometry.width).toBeLessThanOrEqual(geometry.naturalWidth + 1);
    expect(geometry.height).toBeLessThanOrEqual(geometry.naturalHeight + 1);
    expect(Math.abs(geometry.frameWidth! - geometry.width - 2 * (geometry.padding + geometry.border))).toBeLessThan(1.5);
    expect(Math.abs(geometry.frameHeight! - geometry.height - 2 * (geometry.padding + geometry.border))).toBeLessThan(1.5);
    expect(geometry.outerBackground).toBe('rgba(0, 0, 0, 0)');
  }
  expect(await scope.locator('.question-image-frame button').count()).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

test('expanded stem and choice images are readable, proportional and compact only when collapsed', async ({ page }, info) => {
  test.setTimeout(180_000);
  const { bank } = await seedImages(page, info);
  await page.goto(`/banks/${bank.id}`);
  await page.getByRole('button', { name: 'Sửa Câu 1', exact: true }).click();
  const stem = page.getByRole('group', { name: 'Ảnh câu hỏi', exact: true });
  const choice = page.getByRole('group', { name: 'Ảnh lựa chọn 1', exact: true });
  const small = page.getByRole('group', { name: 'Ảnh lựa chọn 2', exact: true });
  for (const [scope, label] of [[stem, 'ảnh câu hỏi'], [choice, 'ảnh lựa chọn 1'], [small, 'ảnh lựa chọn 2']] as const) {
    const thumbnail = scope.locator('.image-editor-thumbnail');
    await expect(thumbnail).toBeVisible();
    expect(await thumbnail.evaluate(node => ({ width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height }))).toEqual({ width: 48, height: 40 });
    const toggle = scope.getByRole('button', { name: `Chỉnh sửa ${label}`, exact: true });
    const controls = await toggle.getAttribute('aria-controls');
    await toggle.click();
    await expect(scope.getByRole('button', { name: `Thu gọn ${label}`, exact: true })).toHaveAttribute('aria-controls', controls!);
    await expect(scope.getByRole('button', { name: `Thu gọn ${label}`, exact: true })).toHaveAttribute('aria-expanded', 'true');
  }
  for (const width of [1440,390]) for (const theme of ['light','dark']) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    if (width === 1440) {
      const horizontal = await stem.locator('.question-images img').first().boundingBox();
      const portrait = await choice.locator('.question-images img').first().boundingBox();
      expect(horizontal!.width).toBeGreaterThan(360);
      expect(horizontal!.height).toBeGreaterThan(120);
      expect(portrait!.height).toBeGreaterThan(240);
    }
    await checkFrames(page, page.locator('body'));
    const large = choice.getByRole('button', { name: 'Xem lớn: Synthetic portrait', exact: true });
    await large.click();
    const modal = page.getByRole('dialog', { name: 'Synthetic portrait', exact: true });
    await expect(modal.locator('img')).toBeVisible();
    await expect.poll(() => modal.locator('img').evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(320);
    expect(await modal.evaluate(node => node.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(large).toBeFocused();
    await expect(page.getByRole('radio', { name: 'Đáp án đúng lựa chọn 1', exact: true })).toBeChecked();
    await expect(page.getByText('Chưa lưu', { exact: true })).toHaveCount(0);
  }
  await stem.getByRole('button', { name: 'Thu gọn ảnh câu hỏi', exact: true }).click();
  await expect(stem.locator('.image-editor-thumbnail')).toBeVisible();
  await expect(stem.locator('.question-images')).toHaveCount(0);
});

test('shared image frames hug horizontal, portrait and small images in workspace, attempt and result', async ({ page }, info) => {
  test.setTimeout(180_000);
  const { bank, question } = await seedImages(page, info);
  await page.goto(`/banks/${bank.id}`);
  await checkFrames(page, page.locator('.q-stream'));
  await page.getByRole('button', { name: 'Sửa Câu 1', exact: true }).click();
  await checkFrames(page, page.getByRole('region', { name: 'Bản xem sạch câu hỏi' }));
  const exam = await (await page.request.post(`/api/v1/banks/${bank.id}/exams`, { data: { title: 'Image geometry', scope_kind: 'whole_bank', settings: { mode: 'exam', shuffle_choices: true } } })).json();
  expect((await page.request.post(`/api/v1/exams/${exam.id}/publish`, { data: { revision: exam.revision } })).ok()).toBeTruthy();
  const attempt = await (await page.request.post(`/api/v1/exams/${exam.id}/attempts`)).json();
  await page.goto(`/attempts/${attempt.id}`);
  const chosen = attempt.items[0].choices.findIndex((item: {id:string}) => item.id === question.correct_choice_id);
  const radio = page.locator('.attempt-choice input[type=radio]').nth(chosen);
  await radio.check();
  for (const width of [1440,390]) for (const theme of ['light','dark']) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await checkFrames(page, page.locator('body'));
    await page.getByRole('button', { name: 'Xem lớn: Synthetic portrait', exact: true }).last().click();
    await expect(page.getByRole('dialog', { name: 'Synthetic portrait', exact: true }).locator('img')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(radio).toBeChecked();
    await expect(page.getByRole('button', { name: 'Nộp bài', exact: true })).toBeVisible();
  }
  await page.getByRole('button', { name: 'Nộp bài', exact: true }).click();
  await expect(page).toHaveURL(/\/result$/);
  for (const width of [1440,390]) for (const theme of ['light','dark']) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await checkFrames(page, page.locator('body'));
  }
  expect((await (await page.request.get(`/api/v1/attempts/${attempt.id}/result`)).json()).correct_count).toBe(1);
});

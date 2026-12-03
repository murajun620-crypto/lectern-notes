import { beforeEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { blankPage, maxPdfPages, type MediaPlacement, type Project } from './model';
import {
  deleteProject,
  exportBackup,
  exportProjectFile,
  importBackup,
  openProjectFile,
  prepareProjectFile,
  saveProjectWithMedia,
  validateProject,
} from './storage';

const { projects, assets } = vi.hoisted(() => ({
  projects: new Map<string, Project>(),
  assets: new Map<string, ArrayBuffer>(),
}));
vi.mock('idb', () => ({
  openDB: async () => ({
    get: (store: string, id: string) => (store === 'assets' ? assets : projects).get(id),
    getKey: (_store: string, id: string) => (assets.has(id) ? id : undefined),
    transaction: () => ({
      done: Promise.resolve(),
      objectStore: (name: string) => {
        const rows: Map<string, Project | ArrayBuffer> = name === 'assets' ? assets : projects;
        return {
          get: (id: string) => rows.get(id),
          getKey: (id: string) => (rows.has(id) ? id : undefined),
          getAll: () => [...rows.values()],
          getAllKeys: () => [...rows.keys()],
          put: (value: Project | ArrayBuffer, id?: string) =>
            rows.set(id ?? (value as Project).id, value),
          add: (value: ArrayBuffer, id: string) => rows.set(id, value),
          delete: (id: string) => rows.delete(id),
        };
      },
    }),
  }),
}));

describe('editable Lectern project files', () => {
  const header = 'LECTERN/1\n';
  const original = new TextEncoder().encode('%PDF-1.7 identical source').buffer;
  const image = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 42).buffer;
  const clip = new TextEncoder().encode('%PDF-1.7 embedded page source').buffer;
  const bounds = { x: -5, y: 90, width: 120, height: 60 };
  const imagePlacement: MediaPlacement = {
    ...bounds,
    id: 'media-image',
    assetId: 'fixed-photo',
    kind: 'image',
    mimeType: 'image/png',
    name: '写真.png',
    ink: {
      width: 800,
      height: 400,
      strokes: [
        {
          id: 'image-ink',
          tool: 'pen',
          color: '#fc1234',
          width: 3,
          points: [{ x: 420, y: 180, p: 0.5 }],
        },
      ],
    },
  };
  const pdfPlacement: MediaPlacement = {
    ...bounds,
    id: 'media-pdf',
    assetId: 'embedded-document',
    kind: 'pdf',
    sourcePage: 4,
    name: '補助資料.pdf',
  };
  let project: Project;
  beforeEach(() => {
    projects.clear();
    assets.clear();
    project = {
      id: 'existing-project',
      name: '資料',
      createdAt: 0,
      updatedAt: 1,
      currentPage: 0,
      pages: ['original', 'appended'].map((assetId) => ({
        ...blankPage(),
        assetId,
        sourcePage: 1,
      })),
    };
    projects.set(project.id, project);
    for (const pg of project.pages) assets.set(pg.assetId!, original);
  });

  it('recognizes its own unchanged file with two references to identical PDFs', async () => {
    const blob = await exportProjectFile(project);
    expect(await blob.slice(0, header.length).text()).toBe(header);
    const prepared = await prepareProjectFile(new File([blob], '資料.lectern'));
    expect(prepared.conflict).toBe(false);
    expect(prepared.project).toEqual(project);
    expect(prepared.assets.size).toBe(0);
  });

  it('preserves inserted paper patterns when a project file is opened on a new device', async () => {
    const sheets = [blankPage(720, 410, 'lined'), blankPage(360, 640, 'grid')];
    project.pages.push(...sheets);
    const blob = await exportProjectFile(project);
    projects.clear();
    assets.clear();

    const prepared = await prepareProjectFile(new File([blob], '資料.lectern'));
    expect(prepared.project.pages.slice(-2)).toEqual(sheets);
  });

  it('preserves video playback settings alongside video placements from older projects', async () => {
    const video = { ...bounds, id: 'video', videoId: 'M7lc1UVf-VE' };
    const videos = [
      video,
      { ...video, id: 'looping-video', loop: true, hideControls: true },
      { ...video, id: 'interval-on', loop: true, loopRange: { start: 0, end: 9.5 } },
      { ...video, id: 'interval-off', loop: false, loopRange: { start: 3.25, end: 9.5 } },
    ];
    project.pages[0].videos = videos;
    const file = await exportProjectFile(project);
    projects.clear();
    assets.clear();

    const { project: restored } = await prepareProjectFile(new File([file], '資料.lectern'));
    expect(restored.pages[0].videos).toEqual(videos);
  });

  it('rejects malformed video loop intervals in imported projects', () => {
    for (const loopRange of [
      null,
      [],
      { start: 1 },
      { start: '3', end: 9 },
      { start: -1, end: 9 },
      { start: 3, end: 3 },
      { start: 9, end: 3 },
      { start: 3, end: Infinity },
      { start: NaN, end: 9 },
    ]) {
      const video = { ...bounds, id: 'interval', videoId: 'M7lc1UVf-VE', loopRange };
      const pages = [{ ...project.pages[0], videos: [video] }];
      expect(() => validateProject({ ...project, pages })).toThrow('データ形式が不正');
    }
  });

  it('compares the actual PDF even if the embedded source ID matches a local PDF', async () => {
    const file = await exportProjectFile(project);
    const zip = await JSZip.loadAsync(await file.slice(header.length).arrayBuffer());
    zip.file('assets/original.pdf', '%PDF-1.7 different source');
    const body = await zip.generateAsync({ type: 'arraybuffer' });
    const prepared = await prepareProjectFile(new File([header, body], '資料.lectern'));
    expect(prepared.conflict).toBe(true);
    expect(prepared.project.pages[0].assetId).toMatch(/^sha256-/);
    expect(prepared.project.pages[1].assetId).toBe('appended');
    await expect(openProjectFile(prepared)).rejects.toThrow('置き換える');
    expect(assets.get('original')).toBe(original);
  });

  it('reopens images, their ink, and embedded PDF pages from a project file on a new device', async () => {
    project.pages[0].media = [imagePlacement, pdfPlacement];
    assets.set(imagePlacement.assetId, image);
    assets.set(pdfPlacement.assetId, clip);

    const file = await exportProjectFile(project);
    const same = await prepareProjectFile(new File([file], '資料.lectern'));
    expect(same.conflict).toBe(false);
    expect(same.assets.size).toBe(0);
    const zip = await JSZip.loadAsync(await file.slice(header.length).arrayBuffer());
    expect(JSON.parse(await zip.file('project.json')!.async('string')).version).toBe(2);
    expect(await zip.file(`assets/${imagePlacement.assetId}.png`)!.async('arraybuffer')).toEqual(
      image,
    );
    expect(await zip.file(`assets/${pdfPlacement.assetId}.pdf`)!.async('arraybuffer')).toEqual(
      clip,
    );

    projects.clear();
    assets.clear();
    const prepared = await prepareProjectFile(new File([file], '資料.lectern'));
    const restored = await openProjectFile(prepared);
    const [restoredImage, restoredPdf] = restored.pages[0].media!;
    expect(restoredImage).toEqual({
      ...imagePlacement,
      assetId: expect.stringMatching(/^sha256-/),
    });
    expect(restoredPdf).toEqual({ ...pdfPlacement, assetId: expect.stringMatching(/^sha256-/) });
    expect(assets.get(restoredImage.assetId)).toEqual(image);
    expect(assets.get(restoredPdf.assetId)).toEqual(clip);
  });

  it('restores one PDF asset with ink for individual attachment pages', async () => {
    const packed = await PDFDocument.create();
    packed.addPage([800, 400]);
    packed.addPage([450, 450]);
    packed.addPage([600, 800]);
    const data = new Uint8Array(await packed.save()).buffer;
    const firstInk = imagePlacement.ink!;
    const attachment = {
      ...pdfPlacement,
      sourcePage: 1,
      pageCount: 3,
      ink: firstInk,
      pageInks: {
        3: {
          width: 600,
          height: 800,
          strokes: [{ ...firstInk.strokes[0], id: 'later-page', color: '#123456' }],
        },
      },
    };
    project.pages[0].media = [attachment];
    await saveProjectWithMedia(project, { id: attachment.assetId, data });
    const file = await exportProjectFile(project);
    const backup = await exportBackup(project);
    const zip = await JSZip.loadAsync(await file.slice(header.length).arrayBuffer());
    expect(Object.keys(zip.files).filter((name) => name.includes(attachment.assetId))).toEqual([
      `assets/${attachment.assetId}.pdf`,
    ]);
    projects.clear();
    assets.clear();

    const restored = await openProjectFile(
      await prepareProjectFile(new File([file], '資料.lectern')),
    );
    const restoredBackup = await importBackup(new File([backup], '資料.lecture.zip'));
    for (const copy of [restored, restoredBackup]) {
      const media = copy.pages[0].media![0];
      expect(media).toEqual({ ...attachment, assetId: expect.any(String) });
      expect(assets.get(media.assetId)).toEqual(data);
    }
  });

  it('rejects PDF attachment counts and ink outside the stored page range', () => {
    const ink = imagePlacement.ink!;
    const attachment = { ...pdfPlacement, sourcePage: 1, pageCount: 3 };
    for (const invalid of [
      { ...attachment, pageCount: 0 },
      { ...attachment, pageCount: null },
      { ...attachment, pageCount: 2.5 },
      { ...attachment, pageCount: maxPdfPages + 1 },
      { ...attachment, sourcePage: 20_000 },
      { ...attachment, pageInks: [ink] },
      { ...attachment, pageInks: { 1: ink } },
      { ...attachment, pageInks: { 4: ink } },
      { ...attachment, pageInks: { '02': ink } },
      { ...attachment, pageInks: { 2: { ...ink, width: 0 } } },
      { ...imagePlacement, pageCount: 2 },
    ]) {
      const pages = [{ ...project.pages[0], media: [invalid] }, ...project.pages.slice(1)];
      expect(() => validateProject({ ...project, pages })).toThrow('データ形式が不正');
    }
  });

  it('rejects a replaced attachment with mismatched file data before saving anything', async () => {
    project.pages[0].media = [imagePlacement];
    assets.set(imagePlacement.assetId, image);
    const file = await exportProjectFile(project);
    const zip = await JSZip.loadAsync(await file.slice(header.length).arrayBuffer());
    zip.file(`assets/${imagePlacement.assetId}.png`, clip);
    const bad = await zip.generateAsync({ type: 'arraybuffer' });
    await expect(prepareProjectFile(new File([header, bad], '資料.lectern'))).rejects.toThrow(
      'ファイル内の画像が不正',
    );
    expect(assets.get(imagePlacement.assetId)).toBe(image);
  });

  it('restores a media backup with fresh asset IDs and retains media shared with a duplicate', async () => {
    project.pages[0].media = [imagePlacement];
    await saveProjectWithMedia(project, { id: imagePlacement.assetId, data: image });
    const backup = await exportBackup(project);
    const restored = await importBackup(new File([backup], '資料.lecture.zip'));
    const restoredImage = restored.pages[0].media![0];
    expect(restoredImage).toEqual({ ...imagePlacement, assetId: expect.any(String) });
    expect(restoredImage.assetId).not.toBe(imagePlacement.assetId);
    expect(assets.get(restoredImage.assetId)).toEqual(image);

    const duplicate = { ...structuredClone(project), id: 'duplicate' };
    projects.set(duplicate.id, duplicate);
    await deleteProject(project.id);
    expect(assets.get(imagePlacement.assetId)).toBe(image);
    await deleteProject(duplicate.id);
    expect(assets.has(imagePlacement.assetId)).toBe(false);
    expect(assets.get(restoredImage.assetId)).toEqual(image);
  });

  it('distinguishes legacy backups from project files even if renamed', async () => {
    const backup = await exportBackup(project);
    const zip = await JSZip.loadAsync(await backup.arrayBuffer());
    expect(JSON.parse(await zip.file('project.json')!.async('string'))).toMatchObject({
      format: 'lectern',
      version: 2,
    });
    await expect(prepareProjectFile(new File([backup], '資料.lectern'))).rejects.toThrow(
      '.lectern',
    );
  });
});

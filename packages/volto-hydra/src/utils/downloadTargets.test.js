/**
 * What an item offers to download, for the link picker's Downloads level.
 *
 * The type schema decides which fields are files, not a list of type names: a
 * site's own types (a resource with an attachment and a transcript, no primary
 * field) are offered the same way a File is. An empty field is not offered, and
 * a page's preview image is not a download.
 */
import { describe, test, expect } from 'vitest';
import {
  downloadPick,
  downloadTargets,
  fileFieldsOf,
  parseDownloadUrl,
} from './downloadTargets';

const IMAGE_TYPES = ['Image'];

const FILE_SCHEMA = {
  properties: {
    title: { title: 'Title', type: 'string' },
    file: { title: 'File', type: 'object', factory: 'File', widget: 'file' },
  },
  fieldsets: [{ id: 'default', fields: ['title', 'file'] }],
};

const RESOURCE_SCHEMA = {
  properties: {
    title: { title: 'Title', type: 'string' },
    preview_image: { title: 'Preview image', type: 'object', widget: 'image' },
    transcript: { title: 'Transcript', type: 'object', widget: 'file' },
    attachment: { title: 'Attachment', type: 'object', widget: 'file' },
  },
  fieldsets: [
    { id: 'default', fields: ['title', 'attachment', 'transcript'] },
    { id: 'settings', fields: ['preview_image'] },
  ],
};

const IMAGE_SCHEMA = {
  properties: {
    title: { title: 'Title', type: 'string' },
    image: { title: 'Image', type: 'object', widget: 'image' },
  },
  fieldsets: [{ id: 'default', fields: ['title', 'image'] }],
};

const pdf = (filename, size) => ({
  'content-type': 'application/pdf',
  filename,
  size,
  download: 'ignored',
});

describe('fileFieldsOf', () => {
  test('a file field of any type, in fieldset order', () => {
    expect(fileFieldsOf(RESOURCE_SCHEMA, 'resource', IMAGE_TYPES)).toEqual([
      { field: 'attachment', title: 'Attachment' },
      { field: 'transcript', title: 'Transcript' },
    ]);
  });

  test('an image field only for an image type', () => {
    expect(fileFieldsOf(IMAGE_SCHEMA, 'Image', IMAGE_TYPES)).toEqual([
      { field: 'image', title: 'Image' },
    ]);
    expect(fileFieldsOf(IMAGE_SCHEMA, 'Document', IMAGE_TYPES)).toEqual([]);
  });
});

describe('downloadTargets', () => {
  test('a File offers its file, at the item’s download address', () => {
    const content = {
      '@type': 'File',
      title: 'Annual report',
      file: pdf('annual-report.pdf', 19968),
    };
    expect(downloadTargets('/annual-report', content, FILE_SCHEMA, IMAGE_TYPES)).toEqual([
      {
        field: 'file',
        title: 'File',
        filename: 'annual-report.pdf',
        contentType: 'application/pdf',
        size: 19968,
        url: '/annual-report/@@download/file',
      },
    ]);
  });

  test('a field with no file in it is not offered', () => {
    const content = {
      '@type': 'resource',
      attachment: pdf('slides.pdf', 2048),
      transcript: null,
    };
    expect(
      downloadTargets('/talk', content, RESOURCE_SCHEMA, IMAGE_TYPES).map((t) => t.field),
    ).toEqual(['attachment']);
  });

  test('two files are two downloads; the preview image is neither', () => {
    const content = {
      '@type': 'resource',
      preview_image: { 'content-type': 'image/png', filename: 'p.png', size: 9 },
      attachment: pdf('slides.pdf', 2048),
      transcript: pdf('transcript.pdf', 4096),
    };
    expect(
      downloadTargets('/talk', content, RESOURCE_SCHEMA, IMAGE_TYPES).map((t) => t.url),
    ).toEqual(['/talk/@@download/attachment', '/talk/@@download/transcript']);
  });

  test('an Image offers its image', () => {
    const content = {
      '@type': 'Image',
      image: { 'content-type': 'image/jpeg', filename: 'photo.jpg', size: 9 },
    };
    expect(
      downloadTargets('/photo', content, IMAGE_SCHEMA, IMAGE_TYPES).map((t) => t.url),
    ).toEqual(['/photo/@@download/image']);
  });
});

describe('parseDownloadUrl', () => {
  test('a download address names its item and field', () => {
    expect(parseDownloadUrl('/a/report.pdf/@@download/file')).toEqual({
      item: '/a/report.pdf',
      field: 'file',
    });
  });

  test('a page or a fragment is not a download', () => {
    expect(parseDownloadUrl('/a/page')).toBeNull();
    expect(parseDownloadUrl('/a/page#intro')).toBeNull();
  });
});

describe('downloadPick', () => {
  test('carries the file’s type and size as the catalog would', () => {
    const content = { '@type': 'File', title: 'Annual report' };
    const [target] = downloadTargets(
      '/annual-report',
      { ...content, file: pdf('annual-report.pdf', 19968) },
      FILE_SCHEMA,
      IMAGE_TYPES,
    );
    expect(downloadPick(target, content)).toEqual({
      '@id': '/annual-report/@@download/file',
      title: 'Annual report',
      portal_type: 'File',
      mime_type: 'application/pdf',
      getObjSize: '19.5 KB',
    });
  });
});

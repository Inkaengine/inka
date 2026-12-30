/**
 * A locked block's settings are shown as text by ReadOnlyForm. Its regions are
 * not settings: the editable form draws a `blocks_layout` field with a hidden
 * widget, and the sidebar lists the region's blocks in a section of its own.
 * ReadOnlyForm skips fields by widget rather than drawing them through the
 * widget registry, so a region it does not know is shown as a setting with no
 * value ("—") — once for every region, under every block that holds the one
 * selected.
 */
import React from 'react';
import { describe, test, expect } from 'vitest';
import { render } from '@testing-library/react';

import { IntlProvider } from 'react-intl';
import { ReadOnlyForm, ReadOnlyField, ReadOnlyFormField, formatReadOnlyValue } from './ReadOnlyForm';

const schema = {
  fieldsets: [
    { id: 'default', title: 'Default', fields: ['sidebar', 'heading', 'main'] },
  ],
  properties: {
    sidebar: {
      title: 'Sidebar',
      choices: [
        ['none', 'None'],
        ['left', 'Left'],
      ],
    },
    heading: { title: 'Heading', widget: 'blocks_layout', allowedBlocks: ['title'] },
    main: { title: 'Main content', widget: 'blocks_layout' },
  },
};

describe('ReadOnlyForm', () => {
  test("shows a locked block's settings, not its regions", () => {
    const { container } = render(
      <ReadOnlyForm schema={schema} formData={{ sidebar: 'left' }} />,
    );
    const labels = [...container.querySelectorAll('.readonly-field-label')].map(
      (label) => label.textContent,
    );
    expect(labels).toEqual(['Sidebar']);
    expect(container.querySelector('.readonly-field-value').textContent).toBe(
      'Left',
    );
  });
});

/**
 * A choice from a named vocabulary is stored and served as the vocabulary's
 * term: `{ token, title }` (an item's `language` is `{ token: "de", title:
 * "Deutsch" }`). Shown read only, a person reads its title, not its JSON.
 */
describe('formatReadOnlyValue: a vocabulary term', () => {
  const field = { title: 'Language', vocabulary: { '@id': 'plone.app.vocabularies.SupportedContentLanguages' } };

  test('is shown by its title', () => {
    expect(formatReadOnlyValue(field, { token: 'de', title: 'Deutsch' })).toBe('Deutsch');
  });

  test('is shown by its token when it has no title', () => {
    expect(formatReadOnlyValue(field, { token: 'de' })).toBe('de');
  });

  test('several are shown by their titles', () => {
    expect(
      formatReadOnlyValue(field, [
        { token: 'en', title: 'English' },
        { token: 'de', title: 'Deutsch' },
      ]),
    ).toBe('English, Deutsch');
  });
});

/**
 * A stored file or image, as plone.restapi serves it: `{ filename,
 * content-type, size, download }` (an image also has its sizes and scales).
 * Shown read only (a translation's shared file), a person reads its name and
 * size and can open it, not its JSON.
 */
describe('a stored file', () => {
  const field = { title: 'File', type: 'object', factory: 'File Upload' };
  const report = {
    filename: 'report.pdf',
    'content-type': 'application/pdf',
    size: 19,
    download: 'http://localhost:8080/Plone/en/report.pdf/@@download/file',
  };

  test('is shown by its name and size', () => {
    expect(formatReadOnlyValue(field, report)).toBe('report.pdf (19 B)');
  });

  test('a larger one by its size in KB or MB', () => {
    expect(formatReadOnlyValue(field, { ...report, size: 1536 })).toBe('report.pdf (1.5 KB)');
    expect(formatReadOnlyValue(field, { ...report, size: 3 * 1024 * 1024 })).toBe(
      'report.pdf (3 MB)',
    );
  });

  test('by its name alone when its size is not known', () => {
    const { size, ...unsized } = report;
    expect(formatReadOnlyValue(field, unsized)).toBe('report.pdf');
  });

  test('an image the same way', () => {
    const image = {
      filename: 'logo.jpg',
      'content-type': 'image/jpeg',
      size: 2048,
      width: 120,
      height: 60,
      download: 'http://localhost:8080/Plone/en/logo.jpg/@@images/image.jpeg',
      scales: { thumb: { download: 'http://localhost:8080/Plone/en/logo.jpg/@@images/image-128.jpeg' } },
    };
    expect(formatReadOnlyValue({ title: 'Image', factory: 'Image' }, image)).toBe('logo.jpg (2 KB)');
  });

  test('links to the file', () => {
    const { container } = render(<ReadOnlyField id="file" schema={field} value={report} />);
    const link = container.querySelector('.readonly-field-value a');
    expect(link?.textContent).toBe('report.pdf (19 B)');
    expect(link?.getAttribute('href')).toMatch(/report\.pdf\/@@download\/file$/);
  });
});

/**
 * A read-only field in an otherwise editable form (the add form, the page's
 * fields in the sidebar) is drawn with Volto's own widgets' markup, so it
 * lines up and looks as its neighbours do with no styling of its own: a value
 * as TextWidget draws it, its input read only; a stored file as FileWidget
 * names one it already has.
 */
describe('ReadOnlyFormField', () => {
  const language = {
    title: 'Language',
    vocabulary: { '@id': 'plone.app.vocabularies.SupportedContentLanguages' },
  };
  const image = {
    title: 'Image',
    factory: 'Image',
    multilingual_options: { language_independent: true },
  };
  const logo = { filename: 'logo.jpg', size: 2048, download: 'http://localhost:8080/Plone/en/logo.jpg/@@images/image' };
  const renderField = (id, schema, value) =>
    render(
      <IntlProvider locale="en" messages={{}}>
        <ReadOnlyFormField id={id} fieldSet="default" {...schema} value={value} />
      </IntlProvider>,
    );

  test("a value as TextWidget draws it, in a read-only input", () => {
    const { container } = renderField('language', language, { token: 'de', title: 'Deutsch' });
    expect(container.querySelector('.four.wide.column label')?.textContent).toBe('Language');
    const input = container.querySelector('.eight.wide.column .ui.input input#field-language');
    expect(input?.value).toBe('Deutsch');
    expect(input?.readOnly).toBe(true);
  });

  test('a stored file as FileWidget names one, linked', () => {
    const { container } = renderField('image', image, logo);
    const link = container.querySelector('.eight.wide.column .field-file-name a');
    expect(link?.textContent).toBe('logo.jpg (2 KB)');
    expect(link?.getAttribute('href')).toMatch(/logo\.jpg\/@@images\/image$/);
    expect(container.querySelector('input')).toBeNull();
  });

  test('marked read only, and shared when it is', () => {
    const { container } = renderField('image', image, logo);
    const wrapper = container.querySelector('.field-wrapper-image');
    expect(wrapper.className).toMatch(/\breadonly-field\b/);
    expect(wrapper.className).toMatch(/\blanguage-independent-field\b/);
  });

  test("without Volto's icon saying a value entered here overwrites the other languages'", () => {
    // Nothing can be entered: the value is the one the translation shares.
    const { container } = renderField('image', image, logo);
    expect(container.querySelector('.languageIndependent-icon')).toBeNull();
  });
});

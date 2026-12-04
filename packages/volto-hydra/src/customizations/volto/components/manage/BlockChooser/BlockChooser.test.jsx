import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Provider } from 'react-intl-redux';
import configureStore from 'redux-mock-store';
import jwt from 'jsonwebtoken';
import BlockChooser from './BlockChooser';

const store = configureStore()({
  intl: { locale: 'en', messages: {} },
  userSession: { token: jwt.sign({ fullname: 'Test' }, 'secret') },
});

// A single block that is NOT `mostUsed`, so the "Most used" section is empty.
const blocksConfig = {
  text: {
    id: 'text',
    title: 'Text',
    icon: {},
    group: 'text',
    restricted: false,
    mostUsed: false,
  },
};

// What a container allows: two types the site's chooser taxonomy files under
// DIFFERENT sections. A cards block is exactly this — `card` and `listing`.
const containerBlocksConfig = {
  card: {
    id: 'card',
    title: 'Card',
    icon: {},
    group: 'common',
    restricted: true,
    mostUsed: false,
  },
  listing: {
    id: 'listing',
    title: 'Listing',
    icon: {},
    group: 'dynamic',
    restricted: true,
    mostUsed: false,
  },
};

/**
 * The block chooser must not render a section that has no available blocks, and must default-open
 * the first section that DOES. blocksAvailable.mostUsed is always set (to a possibly-empty array),
 * so the stock key-presence filter let an empty "Most used" section through — and, being first, it
 * default-opened. This shadow filters groups by their block count instead.
 */
describe('BlockChooser (shadow) — empty sections', () => {
  it('hides the empty "Most used" section and opens the first non-empty section', () => {
    // The PAGE palette: no allow-list, so this is the accordion's own path.
    render(
      <Provider store={store}>
        <BlockChooser
          onInsertBlock={() => {}}
          currentBlock="theblockid"
          blocksConfig={blocksConfig}
        />
      </Provider>,
    );
    // The empty "Most used" section must not render at all...
    expect(screen.queryByText('Most used')).toBeNull();
    // ...and the first NON-empty section ('Text') is the one that defaults open.
    expect(screen.getByLabelText('Fold Text blocks')).toBeInTheDocument();
  });
});

/**
 * A block may say what it is for (`description`). The chooser is where an author
 * picks between blocks, so the description is there, as the block button's tooltip.
 */
describe('BlockChooser (shadow) — block descriptions', () => {
  it("gives a block's button its description", () => {
    render(
      <Provider store={store}>
        <BlockChooser
          onInsertBlock={() => {}}
          currentBlock="theblockid"
          blocksConfig={{
            text: {
              ...blocksConfig.text,
              description: 'Paragraphs, headings and lists. [Guidance](https://example.com/text)',
            },
          }}
          allowedBlocks={['text']}
        />
      </Provider>,
    );
    expect(screen.getByRole('button', { name: /Text/ })).toHaveAttribute(
      'title',
      // A tooltip cannot hold a link: the link's words stay, its URL goes.
      'Paragraphs, headings and lists. Guidance',
    );
  });
});

/**
 * Every type a CONTAINER allows is offered at once, with no section to open.
 *
 * The accordion is there to tame the page palette: forty-odd blocks, grouped,
 * one section open. A container's `allowedBlocks` is already a short, deliberate
 * list — the answer, not a menu to narrow — and grouping it by the site's
 * page-level taxonomy only hides part of it.
 *
 * A cards block allows two types, `card` and `listing`. The NSW design system
 * files `listing` under "Dynamic" and leaves `card` in "Common" (its taxonomy
 * assumes restricted child blocks are never offered in the chooser, which is
 * wrong: an allow-list bypasses `restricted` entirely). Dynamic sorts first, so
 * '+' inside a cards block opened on Listing and the Card was behind a collapsed
 * "Common" — one of two options, hidden, with nothing to say it was there.
 */
describe('BlockChooser (shadow) — what a container allows', () => {
  it('offers every allowed type at once, with no section to unfold', () => {
    render(
      <Provider store={store}>
        <BlockChooser
          onInsertBlock={() => {}}
          currentBlock="theblockid"
          blocksConfig={containerBlocksConfig}
          allowedBlocks={['card', 'listing']}
        />
      </Provider>,
    );
    expect(screen.getByRole('button', { name: /Card/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Listing/ })).toBeInTheDocument();
    // No section titles at all: nothing is folded away.
    expect(screen.queryByText('Common')).toBeNull();
    expect(screen.queryByText('Dynamic')).toBeNull();
  });

  it("keeps the container's own order, not the taxonomy's", () => {
    render(
      <Provider store={store}>
        <BlockChooser
          onInsertBlock={() => {}}
          currentBlock="theblockid"
          blocksConfig={containerBlocksConfig}
          allowedBlocks={['listing', 'card']}
        />
      </Provider>,
    );
    const offered = screen
      .getAllByRole('button')
      .map((b) => b.textContent)
      .filter((t) => t === 'Card' || t === 'Listing');
    expect(offered).toEqual(['Listing', 'Card']);
  });
});

/**
 * ...but only while the whole list is one glance. Three buttons to a row (the
 * chooser is 310px wide, its buttons 100px — theme blocks.less), so six is two
 * rows. A container that allows more than that is a menu again, and the
 * accordion is the right shape for a menu.
 */
describe('BlockChooser (shadow) — a long allow-list', () => {
  const many = Object.fromEntries(
    ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id, i) => [
      id,
      {
        id,
        title: `Block ${id.toUpperCase()}`,
        icon: {},
        group: i < 4 ? 'text' : 'media',
        restricted: true,
        mostUsed: false,
      },
    ]),
  );

  it('goes back to sections once it no longer fits in two rows', () => {
    render(
      <Provider store={store}>
        <BlockChooser
          onInsertBlock={() => {}}
          currentBlock="theblockid"
          blocksConfig={many}
          allowedBlocks={['a', 'b', 'c', 'd', 'e', 'f', 'g']}
        />
      </Provider>,
    );
    expect(screen.getByLabelText('Fold Text blocks')).toBeInTheDocument();
  });

  it('and shows all six flat when it does fit', () => {
    const six = ['a', 'b', 'c', 'd', 'e', 'f'];
    render(
      <Provider store={store}>
        <BlockChooser
          onInsertBlock={() => {}}
          currentBlock="theblockid"
          blocksConfig={many}
          allowedBlocks={six}
        />
      </Provider>,
    );
    expect(screen.queryByLabelText('Fold Text blocks')).toBeNull();
    for (const id of six) {
      expect(
        screen.getByRole('button', { name: new RegExp(`Block ${id.toUpperCase()}`) }),
      ).toBeInTheDocument();
    }
  });
});

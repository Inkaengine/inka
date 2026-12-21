import React from 'react';
import useUser from '@plone/volto/hooks/user/useUser';
import PropTypes from 'prop-types';
import filter from 'lodash/filter';
import map from 'lodash/map';
import groupBy from 'lodash/groupBy';
import isEmpty from 'lodash/isEmpty';
import { Accordion, Button } from 'semantic-ui-react';
import { useIntl, defineMessages } from 'react-intl';
import Icon from '@plone/volto/components/theme/Icon/Icon';
import AnimateHeight from 'react-animate-height';
import config from '@plone/volto/registry';
import { formatMessageWithFallback } from '@plone/volto/helpers/I18n/I18n';
import upSVG from '@plone/volto/icons/up-key.svg';
import downSVG from '@plone/volto/icons/down-key.svg';
import BlockChooserSearch from '@plone/volto/components/manage/BlockChooser/BlockChooserSearch';
import { FormattedMessage } from 'react-intl';
import { unlinkedText } from '../../../../../utils/linkedText';

const messages = defineMessages({
  fold: {
    id: 'Fold',
    defaultMessage: 'Fold',
  },
  unfold: {
    id: 'Unfold',
    defaultMessage: 'Unfold',
  },
  all: {
    id: 'All',
    defaultMessage: 'All',
  },
});

// Every group open at once: the chooser's first view (Paper 3.2, "All").
const ALL = -2;

const BlockChooser = ({
  currentBlock,
  onInsertBlock,
  onMutateBlock,
  allowedBlocks,
  showRestricted,
  blocksConfig = config.blocks.blocksConfig,
  blockChooserRef,
  properties = {},
  navRoot,
  contentType,
}) => {
  const intl = useIntl();
  const user = useUser();
  const hasAllowedBlocks = !isEmpty(allowedBlocks);

  const filteredBlocksConfig = filter(blocksConfig, (item) => {
    // Check if the block is well formed (has at least id and title)
    const blockIsWellFormed = Boolean(item.title && item.id);
    if (!blockIsWellFormed) {
      return false;
    }
    if (showRestricted) {
      if (hasAllowedBlocks) {
        return allowedBlocks.includes(item.id);
      } else {
        return true;
      }
    } else {
      if (hasAllowedBlocks) {
        return allowedBlocks.includes(item.id);
      } else {
        // Overload restricted as a function, so we can decide the availability of a block
        // depending on this function, given properties (current present blocks) and the
        // block being evaluated
        return typeof item.restricted === 'function'
          ? !item.restricted({
              properties,
              block: item,
              navRoot,
              contentType,
              user,
            })
          : !item.restricted;
      }
    }
  });

  let blocksAvailable = {};
  const mostUsedBlocks = filter(filteredBlocksConfig, (item) => item.mostUsed);
  // Only register "Most used" when it actually has blocks. filter() returns [] (which is truthy),
  // so this used to register an empty group that then rendered as an empty, first, default-open
  // section. Every other group already gets a key only when non-empty (groupBy skips empties).
  if (mostUsedBlocks.length > 0) {
    blocksAvailable.mostUsed = mostUsedBlocks;
  }
  const groupedBlocks = groupBy(filteredBlocksConfig, (item) => item.group);
  blocksAvailable = {
    ...blocksAvailable,
    ...groupedBlocks,
  };

  // Groups with no available blocks aren't keys of blocksAvailable (groupBy skips them, and
  // "Most used" is now registered above only when non-empty), so key presence both hides empty
  // sections AND makes activeIndex=0 land on the first section that has a block.
  const groupBlocksOrder = filter(config.blocks.groupBlocksOrder, (item) =>
    Object.keys(blocksAvailable).includes(item.id),
  );
  // What a CONTAINER allows, in the order it declared. The accordion is there
  // to tame the page palette — forty-odd blocks, grouped, one section open. An
  // allow-list is already a short, deliberate list: the answer, not a menu to
  // narrow. Grouping it by the site's page-level taxonomy only hides part of it,
  // and a two-option list can end up with one option behind a collapsed section
  // (a cards block allows `card` and `listing`; the NSW design system files
  // those under different sections, so '+' offered the Listing and folded the
  // Card away).
  const allowedInOrder = hasAllowedBlocks
    ? filter(
        map(allowedBlocks, (id) =>
          filteredBlocksConfig.find((b) => b.id === id),
        ),
        Boolean,
      )
    : [];

  // Only while the whole list is still ONE GLANCE. The chooser is 310px wide
  // and its block buttons are 100px (theme blocks.less, `.blocks-chooser`), so
  // three to a row: six is two rows. A container that allows a dozen types is
  // a menu again, and the accordion earns its place.
  const FLAT_ROWS = 2;
  const BUTTONS_PER_ROW = 3;
  const showAllAllowed =
    hasAllowedBlocks && allowedInOrder.length <= FLAT_ROWS * BUTTONS_PER_ROW;

  // "Most used" stands above the groups as tiles (Paper 3.2), always in
  // view; the other groups are chips that narrow the list under them to
  // one group, and "All" (the start) lists every group. They stay Volto's
  // accordion underneath, each group a title and its content.
  // A block among the tiles is not listed again under the chips (Paper
  // 3.2 lists what the tiles do not hold), and a group left with nothing
  // gets no chip.
  const mostUsedGroup = groupBlocksOrder.find((item) => item.id === 'mostUsed');
  const listedBlocks = (groupId) =>
    filter(
      blocksAvailable[groupId],
      (block) => !(mostUsedGroup && block.mostUsed),
    );
  const listedGroups = filter(
    groupBlocksOrder,
    (item) => item.id !== 'mostUsed' && listedBlocks(item.id).length > 0,
  );
  const [activeIndex, setActiveIndex] = React.useState(ALL);
  const isOpen = (index) => activeIndex === ALL || activeIndex === index;

  function handleClick(e, titleProps) {
    const { index } = titleProps;
    setActiveIndex(activeIndex === index ? ALL : index);
  }
  const [filterValue, setFilterValue] = React.useState('');

  function blocksAvailableFilter(blocks) {
    return blocks.filter(
      (block) =>
        formatMessageWithFallback(intl, block.title)
          .toLowerCase()
          .includes(filterValue.toLowerCase()) ||
        block.title.toLowerCase().includes(filterValue.toLowerCase()) ||
        filterVariations(block)?.length,
    );
  }
  function filterVariations(block) {
    return block.variations?.filter(
      (variation) =>
        formatMessageWithFallback(intl, variation.title)
          .toLowerCase()
          .includes(filterValue.toLowerCase()) &&
        !variation.title.toLowerCase().includes('default'),
    );
  }

  const ButtonGroup = ({ block }) => {
    const variations = filterVariations(block);
    return (
      <Button.Group key={block.id}>
        <Button
          type="button"
          icon
          basic
          className={block.id}
          // What the block is for, where the author picks between blocks.
          title={unlinkedText(block.description)}
          onClick={(e) => {
            onInsertBlock
              ? onInsertBlock(currentBlock, {
                  '@type': block.id,
                })
              : onMutateBlock(currentBlock, {
                  '@type': block.id,
                });
            e.stopPropagation();
          }}
        >
          <Icon name={block.icon} size="36px" />
          {formatMessageWithFallback(intl, block.title)}
          {filterValue && variations?.[0]?.title && (
            <small>
              {formatMessageWithFallback(intl, variations[0].title)}
            </small>
          )}
        </Button>
      </Button.Group>
    );
  };

  return (
    <div
      className={`blocks-chooser${
        config.experimental.addBlockButton.enabled ? ' new-add-block' : ''
      }`}
      ref={blockChooserRef}
    >
      <BlockChooserSearch
        onChange={(value) => setFilterValue(value)}
        searchValue={filterValue}
      />
      {filterValue ? (
        <>
          {map(blocksAvailableFilter(filteredBlocksConfig), (block) => (
            <ButtonGroup block={block} key={block.id} />
          ))}
          {blocksAvailableFilter(filteredBlocksConfig).length === 0 && (
            <h4 style={{ textAlign: 'center', lineHeight: '40px' }}>
              <FormattedMessage
                id="No results found"
                defaultMessage="No results found"
              />
            </h4>
          )}
        </>
      ) : showAllAllowed ? (
        <div className="blocks-chooser-allowed">
          {map(allowedInOrder, (block) => (
            <ButtonGroup block={block} key={block.id} />
          ))}
        </div>
      ) : (
        <>
          {mostUsedGroup && (
            <div className="blocks-chooser-most-used">
              <div className="blocks-chooser-eyebrow">
                {intl.formatMessage({
                  id: mostUsedGroup.id,
                  defaultMessage: mostUsedGroup.title,
                })}
              </div>
              <div className="blocks-chooser-tiles">
                {map(blocksAvailable.mostUsed, (block) => (
                  <ButtonGroup block={block} key={block.id} />
                ))}
              </div>
            </div>
          )}
          <Accordion
            fluid
            styled
            className={`form${activeIndex === ALL ? ' all-open' : ''}`}
          >
            {listedGroups.length > 1 && (
              <button
                type="button"
                className="blocks-chooser-all"
                aria-pressed={activeIndex === ALL}
                onClick={() => setActiveIndex(ALL)}
              >
                {intl.formatMessage(messages.all)}
              </button>
            )}
            {map(listedGroups, (groupName, index) => (
              <React.Fragment key={groupName.id}>
                <Accordion.Title
                  aria-label={
                    isOpen(index)
                      ? `${intl.formatMessage(messages.fold)} ${
                          groupName.title
                        } blocks`
                      : `${intl.formatMessage(messages.unfold)} ${
                          groupName.title
                        } blocks`
                  }
                  active={isOpen(index)}
                  index={index}
                  onClick={handleClick}
                >
                  {intl.formatMessage({
                    id: groupName.id,
                    defaultMessage: groupName.title,
                  })}
                  <div className="accordion-tools">
                    {isOpen(index) ? (
                      <Icon name={upSVG} size="20px" />
                    ) : (
                      <Icon name={downSVG} size="20px" />
                    )}
                  </div>
                </Accordion.Title>
                <Accordion.Content
                  className={groupName.id}
                  active={isOpen(index)}
                >
                  <AnimateHeight
                    animateOpacity
                    duration={500}
                    height={isOpen(index) ? 'auto' : 0}
                  >
                    {map(listedBlocks(groupName.id), (block) => (
                      <ButtonGroup block={block} key={block.id} />
                    ))}
                  </AnimateHeight>
                </Accordion.Content>
              </React.Fragment>
            ))}
          </Accordion>
        </>
      )}
    </div>
  );
};

BlockChooser.propTypes = {
  currentBlock: PropTypes.string.isRequired,
  onMutateBlock: PropTypes.func,
  onInsertBlock: PropTypes.func,
  allowedBlocks: PropTypes.arrayOf(PropTypes.string),
  blocksConfig: PropTypes.objectOf(PropTypes.any),
};

export default React.forwardRef((props, ref) => (
  <BlockChooser {...props} blockChooserRef={ref} />
));

function ButtonBlock({ block }) {
  const title = block.title || 'Button';
  const href = (Array.isArray(block.href) ? block.href[0] : block.href)?.['@id'] || block.href || '#';

  return (
    <div data-block-uid={block['@uid']} className="button-block">
      <a href={href} data-edit-text="title" data-edit-link="href" className="btn">
        {title}
      </a>
    </div>
  );
}

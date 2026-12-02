<script>
  export let block;
</script>

<div data-block-uid={block['@uid']} class="maps-block">
  {#if (Array.isArray(block.url) ? block.url[0] : block.url)?.['@id']}
    <iframe
      src={(Array.isArray(block.url) ? block.url[0] : block.url)?.['@id']}
      title={block.title || 'Map'}
      allowfullscreen
      loading="lazy"
      style="width: 100%; height: 450px; border: none"
    />
  {:else}
    <p>No map URL set</p>
  {/if}
</div>

<?php
/**
 * The import command's URL substitution — the half a deploy depends on.
 *
 *   php packages/hydra-adapters-wordpress/companion-plugin/import-command.test.php
 *
 * WHY THIS EXISTS
 *
 * A site imported into WordPress carries blocks that reference its files by the
 * path they were AUTHORED against. WordPress serves an upload from
 * wp-content/uploads under the year and month it was filed in, so the builder
 * cannot know the final url and leaves `{{hydra-asset:<path>}}`; this command
 * resolves it. Nothing checked that, and a deploy shipped a whole site whose
 * every video and image was a 404 while reporting success.
 *
 * WP_CLI and the two constants are stubbed because this tests the substitution,
 * not WordPress. The asset pass below adds the few WordPress functions it
 * calls, over a temporary folder.
 * `error` throws, which is what WP_CLI does to end a command.
 */

define('WP_CLI', true);
$tmp = sys_get_temp_dir() . '/hydra-import-' . getmypid();
define('ABSPATH', "{$tmp}/wordpress/");

class WP_CLI
{
    public static function error($message) { throw new RuntimeException($message); }
    public static function warning($message) { fwrite(STDERR, "WARN: {$message}\n"); }
    public static function success($message) { echo "{$message}\n"; }
    public static function log($message) { echo "{$message}\n"; }
    public static function add_command($name, $class) {}
}

require __DIR__ . '/hydra-companion/import-command.php';

$failures = 0;
function ok($condition, $what)
{
    global $failures;
    if ($condition) {
        echo "ok - {$what}\n";
        return;
    }
    $failures++;
    echo "NOT OK - {$what}\n";
}

$command = new Hydra_Import_Command();
$substitute = (new ReflectionClass($command))->getMethod('with_asset_urls');
$substitute->setAccessible(true);

// A video block as the builder emits it: the marker sits inside the
// HTML-escaped JSON of a data-hydra-blocks element, so a substitution anchored
// on JSON quoting would never see it.
$page = [
    'path' => '/',
    'content' =>
        '<div data-hydra-blocks="{&quot;blocks&quot;:{&quot;v&quot;:{&quot;@type&quot;:&quot;video&quot;,'
        . '&quot;url&quot;:[{&quot;@id&quot;:&quot;{{hydra-asset:/videos/frontpage-demo.mp4}}&quot;}]}}}"></div>',
];
$uploaded = ['/videos/frontpage-demo.mp4' => 'http://wp.test/wp-content/uploads/2026/10/demo.mp4'];

$resolved = $substitute->invoke($command, $page, $uploaded);
ok(strpos($resolved, $uploaded['/videos/frontpage-demo.mp4']) !== false, 'the marker becomes the upload url');
ok(strpos($resolved, 'hydra-asset') === false, 'no marker survives');

// An asset the bundle has no bytes for: REFUSED, by name. Publishing it is the
// bug this test exists for.
try {
    $substitute->invoke($command, $page, []);
    ok(false, 'an unresolvable asset is refused');
} catch (RuntimeException $e) {
    ok(
        strpos($e->getMessage(), '/videos/frontpage-demo.mp4') !== false,
        'an unresolvable asset is refused, naming the asset'
    );
}

// Content that references nothing is handed on byte for byte.
$plain = ['path' => '/plain', 'content' => '<p>no assets here</p>'];
ok($substitute->invoke($command, $plain, $uploaded) === $plain['content'], 'assetless content is untouched');

// A file already in the media library is REPLACED where it is. An upload is
// filed under the month it arrived in, so an import run in a later month used
// to write the new file beside the old one: the pages showed the new file and
// the library went on offering the old one to anybody who picked it.
mkdir(ABSPATH . 'wp-admin/includes', 0777, true);
touch(ABSPATH . 'wp-admin/includes/image.php');
mkdir("{$tmp}/bundle", 0777, true);
mkdir("{$tmp}/uploads/2026/10", 0777, true);
file_put_contents("{$tmp}/bundle/demo.mp4", 'new');
file_put_contents("{$tmp}/bundle/added.mp4", 'added');
file_put_contents("{$tmp}/uploads/2026/10/demo.mp4", 'old');

// WordPress in December, with demo.mp4 filed in October as attachment 7.
class Hydra_Test_Wpdb
{
    public $postmeta = 'wp_postmeta';
    public function prepare($sql, ...$values) { return end($values); }
    public function get_var($like) { return $like === '%/demo.mp4' ? 7 : null; }
}
$wpdb = new Hydra_Test_Wpdb();
$inserted = [];
function wp_upload_dir()
{
    global $tmp;
    return ['path' => "{$tmp}/uploads/2026/12", 'url' => 'http://wp.test/uploads/2026/12'];
}
function wp_mkdir_p($dir) { return is_dir($dir) || mkdir($dir, 0777, true); }
function get_attached_file($id) { global $tmp; return "{$tmp}/uploads/2026/10/demo.mp4"; }
function wp_get_attachment_url($id) { return 'http://wp.test/uploads/2026/10/demo.mp4'; }
function wp_insert_attachment($fields, $file) { global $inserted; $inserted[] = $file; return 8; }
function is_wp_error($value) { return false; }
function wp_generate_attachment_metadata($id, $file) { return ['file' => $file]; }
$metadata = [];
function wp_update_attachment_metadata($id, $data) { global $metadata; $metadata[$id] = $data['file']; }

$import = (new ReflectionClass($command))->getMethod('import_assets');
$import->setAccessible(true);
$asset = fn($name) => [
    'path' => "/videos/{$name}", 'filename' => $name, 'title' => $name, 'contentType' => 'video/mp4',
];
$assets = [$asset('demo.mp4'), $asset('added.mp4')];

list(, $dry_urls) = $import->invoke($command, "{$tmp}/bundle", $assets, true);
ok(file_get_contents("{$tmp}/uploads/2026/10/demo.mp4") === 'old', 'a dry run writes nothing');

list(, $urls) = $import->invoke($command, "{$tmp}/bundle", $assets, false);
ok(file_get_contents("{$tmp}/uploads/2026/10/demo.mp4") === 'new', 'the file the library serves is replaced');
ok(!file_exists("{$tmp}/uploads/2026/12/demo.mp4"), 'no second copy is left in this month');
ok($urls['/videos/demo.mp4'] === 'http://wp.test/uploads/2026/10/demo.mp4', 'pages use the address the library has');
ok($metadata[7] === "{$tmp}/uploads/2026/10/demo.mp4", 'its details are read from the replaced file');
ok($inserted === ["{$tmp}/uploads/2026/12/added.mp4"], 'only a new file gets a new entry, in this month');
ok($urls['/videos/added.mp4'] === 'http://wp.test/uploads/2026/12/added.mp4', 'and pages use its address');
ok($dry_urls === $urls, 'a dry run reports the same addresses');

// A page a former import made, and this one does not have, goes: renamed in the
// source, it would stay published at its old address beside the new one. A page
// somebody made here is theirs.
$meta = [11 => '/old', 12 => '/kept'];
$trashed = [];
function get_posts($query)
{
    global $meta;
    return $query['meta_key'] === '_hydra_import_path' ? array_keys($meta) : [];
}
function get_post_meta($id, $key, $single) { global $meta; return $meta[$id]; }
function wp_trash_post($id) { global $trashed; $trashed[] = $id; return true; }
$remove = (new ReflectionClass($command))->getMethod('remove_former_pages');
$remove->setAccessible(true);
ok($remove->invoke($command, ['/kept' => 12, '/new' => 13]) === 1, 'one former page is removed');
ok($trashed === [11], 'and it is the one that left the source');

// The menu is what the manifest says, in its order, each time.
$menu_items = [3 => 'an old item'];
$added = [];
function wp_get_nav_menu_object($slug) { return (object) ['term_id' => 5]; }
function wp_get_nav_menu_items($menu) { global $menu_items; return array_map(fn($id) => (object) ['ID' => $id], array_keys($menu_items)); }
function wp_delete_post($id, $force) { global $menu_items; unset($menu_items[$id]); return true; }
function wp_update_nav_menu_item($menu, $item, $fields) { global $added; $added[] = $fields; return 1; }
$fill = (new ReflectionClass($command))->getMethod('fill_menu');
$fill->setAccessible(true);
$fill->invoke($command, 'primary', ['/kept', '/new'], ['/kept' => 12, '/new' => 13]);
ok($menu_items === [], 'what the menu had is replaced');
ok(array_column($added, 'menu-item-object-id') === [12, 13], 'by the manifest\'s pages, in order');
ok(array_unique(array_column($added, 'menu-item-status')) === ['publish'], 'where a visitor sees them');
try {
    $fill->invoke($command, 'primary', ['/gone'], ['/kept' => 12]);
    ok(false, 'a menu page that was not imported is refused');
} catch (RuntimeException $e) {
    ok(strpos($e->getMessage(), '/gone') !== false, 'a menu page that was not imported is refused, by name');
}

echo $failures === 0 ? "\nall passed\n" : "\n{$failures} failed\n";
exit($failures === 0 ? 0 : 1);

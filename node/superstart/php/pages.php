<?php
/**
 * Superstart post step: the blocks overview and the Gutenberg test page.
 *
 * Run by `labelvier superstart` inside the wordpress container:
 *   wp eval-file /tmp/superstart-php/pages.php blocks gutenberg   (lib.php next to it)
 * Prints one JSON line: { "blocks": { "id", "url", "rows", "layouts", "gutenberg" }, "gutenberg": { "id", "url" } }.
 *
 * Label Vier content blocks are the layouts of ACF flexible content fields (usually `blocks`, rendered
 * by template-parts/blocks/<layout>.php). The overview gets one row per layout with example values,
 * plus one row per variation: every other choice of a select/radio/button group, a true/false turned
 * off, an optional image left out. Gutenberg blocks of the theme (its block.json files and ACF blocks)
 * are added as blocks with their example attributes, styles and variations.
 *
 * The page is rebuilt on every run, so a new block shows up by itself. Only local test data.
 */

if (!defined('ABSPATH')) {
	exit(1);
}

require_once '/tmp/superstart-php/lib.php';

$want = isset($args) ? $args : array();
$result = array();

/** Names of the theme's own Gutenberg blocks: its block.json files and the ACF blocks it registers. */
function superstart_theme_block_names() {
	$names = array();
	$dir = get_stylesheet_directory();
	if (is_dir($dir)) {
		$files = new RecursiveIteratorIterator(new RecursiveCallbackFilterIterator(
			new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS),
			function ($file) {
				return !in_array($file->getFilename(), array('node_modules', 'vendor', '.git'), true);
			}
		));
		foreach ($files as $file) {
			if ($file->getFilename() === 'block.json') {
				$json = json_decode((string) file_get_contents($file->getPathname()), true);
				if (!empty($json['name'])) {
					$names[] = $json['name'];
				}
			}
		}
	}
	if (function_exists('acf_get_block_types')) {
		$names = array_merge($names, array_keys(acf_get_block_types()));
	}
	return array_values(array_unique($names));
}

function superstart_block_markup($name, $attrs) {
	$json = $attrs ? ' ' . wp_json_encode($attrs) : '';
	return '<!-- wp:' . preg_replace('#^core/#', '', $name) . $json . ' /-->';
}

/** Gutenberg markup for the theme's blocks: heading, example, every style and variation. */
function superstart_gutenberg_blocks(&$count) {
	$registry = WP_Block_Type_Registry::get_instance();
	$styles = WP_Block_Styles_Registry::get_instance();
	$out = '';
	foreach (superstart_theme_block_names() as $name) {
		$type = $registry->get_registered($name);
		if (!$type) {
			continue;
		}
		$example = isset($type->example['attributes']) ? $type->example['attributes'] : array();
		$out .= '<!-- wp:heading --><h2 class="wp-block-heading">' . esc_html($type->title ?: $name) . '</h2><!-- /wp:heading -->';
		$out .= superstart_block_markup($name, $example);
		$count++;
		foreach (array_keys($styles->get_registered_styles_for_block($name)) as $style) {
			$out .= superstart_block_markup($name, array_merge($example, array('className' => 'is-style-' . $style)));
			$count++;
		}
		foreach ((array) $type->variations as $variation) {
			$out .= superstart_block_markup($name, array_merge($example, (array) ($variation['attributes'] ?? array())));
			$count++;
		}
	}
	return $out;
}

if (in_array('gutenberg', $want, true)) {
	$content = '<!-- wp:heading --><h2 class="wp-block-heading">Gutenberg-testpagina</h2><!-- /wp:heading -->'
		. '<!-- wp:paragraph --><p>Een pagina in de blokeditor om blokken toe te voegen en te testen. Superstart maakt hem alleen aan als hij er nog niet is.</p><!-- /wp:paragraph -->'
		. '<!-- wp:list --><ul class="wp-block-list"><!-- wp:list-item --><li>Eerste punt</li><!-- /wp:list-item --><!-- wp:list-item --><li>Tweede punt</li><!-- /wp:list-item --></ul><!-- /wp:list -->'
		. '<!-- wp:quote --><blockquote class="wp-block-quote"><!-- wp:paragraph --><p>Een citaat.</p><!-- /wp:paragraph --></blockquote><!-- /wp:quote -->'
		. '<!-- wp:buttons --><div class="wp-block-buttons"><!-- wp:button --><div class="wp-block-button"><a class="wp-block-button__link wp-element-button" href="https://example.com">Knop</a></div><!-- /wp:button --></div><!-- /wp:buttons -->';
	// Created once: after that it is the developer's page to play with, never overwritten.
	$page = get_page_by_path('superstart-gutenberg', OBJECT, 'page');
	$id = $page ? $page->ID : superstart_page('superstart-gutenberg', 'Gutenberg-testpagina', $content);
	$result['gutenberg'] = array('id' => $id, 'url' => get_permalink($id));
}

if (in_array('blocks', $want, true)) {
	$gutenberg = 0;
	$markup = superstart_gutenberg_blocks($gutenberg);
	$id = superstart_page('superstart-blokken', 'Blokkenoverzicht', $markup);
	$rows = 0;
	$layouts = 0;
	if (function_exists('acf_get_field_groups')) {
		foreach (acf_get_field_groups(array('post_id' => $id, 'post_type' => 'page')) as $group) {
			foreach ((array) acf_get_fields($group) as $field) {
				if ($field['type'] !== 'flexible_content') {
					continue;
				}
				list($field_rows, $field_layouts) = superstart_rows($field);
				update_field($field['key'], $field_rows, $id);
				$rows += count($field_rows);
				$layouts += $field_layouts;
			}
		}
	}
	$result['blocks'] = array('id' => $id, 'url' => get_permalink($id), 'rows' => $rows, 'layouts' => $layouts, 'gutenberg' => $gutenberg, 'acf' => function_exists('acf_get_field_groups'));
}

echo wp_json_encode($result) . "\n";

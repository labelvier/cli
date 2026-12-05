<?php
/**
 * Superstart data step: fill a freshly installed site with test content, from what the project
 * registers. Nothing project-specific is configured: it asks WordPress.
 *
 * Run by `labelvier superstart` inside the wordpress container, right after the install:
 *   wp --require=<faker autoload> eval-file /tmp/superstart-php/content.php   (lib.php next to it)
 * Prints one JSON line: { "posts": { "<post type>": n }, "terms": n, "pages": n, "menus": n, "acf": n }.
 *
 *  - every public taxonomy: a few terms
 *  - posts and every public custom post type: a few items with title, text, excerpt,
 *    featured image, terms and their ACF fields (flexible content gets a few random layouts)
 *  - a few pages with ACF fields, the same way
 *  - every menu location of the theme: a menu with the pages and the archives of the post types
 *  - WooCommerce products: a price, so they show up in the shop
 * A post type that already has content is left alone, so a hook or fixtures can go first.
 */

require_once '/tmp/superstart-php/lib.php';

$faker = superstart_faker();
$result = array('posts' => array(), 'terms' => 0, 'pages' => 0, 'menus' => 0, 'acf' => 0, 'faker' => (bool) $faker);

$skip_types = array('attachment', 'revision', 'nav_menu_item', 'custom_css', 'customize_changeset', 'oembed_cache', 'user_request', 'wp_block', 'wp_template', 'wp_template_part', 'wp_global_styles', 'wp_navigation', 'wp_font_family', 'wp_font_face', 'acf-field-group', 'acf-field', 'acf-post-type', 'acf-taxonomy', 'acf-ui-options-page', 'shop_order', 'shop_coupon', 'shop_order_refund', 'product_variation', 'page');
$skip_taxonomies = array('nav_menu', 'link_category', 'post_format', 'wp_theme', 'wp_template_part_area', 'wp_pattern_category', 'product_type', 'product_visibility', 'product_shipping_class');

// Terms first, so posts can get them.
foreach (get_taxonomies(array('public' => true), 'objects') as $taxonomy) {
	if (in_array($taxonomy->name, $skip_taxonomies, true) || strpos($taxonomy->name, 'pa_') === 0) {
		continue;
	}
	$existing = get_terms(array('taxonomy' => $taxonomy->name, 'hide_empty' => false, 'fields' => 'ids'));
	if (!is_wp_error($existing) && count($existing) > 1) {
		continue;
	}
	for ($i = 0; $i < 4; $i++) {
		$name = $faker ? ucfirst($faker->unique()->word()) : $taxonomy->labels->singular_name . ' ' . ($i + 1);
		$term = wp_insert_term($name, $taxonomy->name);
		if (!is_wp_error($term)) {
			$result['terms']++;
		}
	}
}

/** Create $count items of a post type. Returns their ids. */
function superstart_create_posts($post_type, $count) {
	$faker = superstart_faker();
	$ids = array();
	$type = get_post_type_object($post_type);
	for ($i = 0; $i < $count; $i++) {
		$id = wp_insert_post(array(
			'post_type' => $post_type,
			'post_status' => 'publish',
			'post_title' => $faker ? superstart_sentence(5) : $type->labels->singular_name . ' ' . ($i + 1),
			'post_content' => superstart_html(3),
			'post_excerpt' => $faker ? $faker->sentence(14) : '',
			'post_date' => $faker ? $faker->dateTimeBetween('-6 months')->format('Y-m-d H:i:s') : current_time('mysql'),
		));
		if (!$id || is_wp_error($id)) {
			continue;
		}
		if (post_type_supports($post_type, 'thumbnail') && ($image = superstart_placeholder())) {
			set_post_thumbnail($id, $image);
		}
		foreach (get_object_taxonomies($post_type) as $taxonomy) {
			$terms = get_terms(array('taxonomy' => $taxonomy, 'hide_empty' => false, 'fields' => 'ids'));
			if (!is_wp_error($terms) && $terms) {
				wp_set_object_terms($id, $faker ? $faker->randomElements($terms, min(2, count($terms))) : array($terms[0]), $taxonomy);
			}
		}
		if ($post_type === 'product') {
			$price = $faker ? (string) $faker->numberBetween(5, 150) : '25';
			update_post_meta($id, '_regular_price', $price);
			update_post_meta($id, '_price', $price);
			update_post_meta($id, '_stock_status', 'instock');
			wp_set_object_terms($id, 'simple', 'product_type');
		}
		$ids[] = $id;
	}
	return $ids;
}

$created = array();
/**
 * Post types of plugins that are no site content (payment forms, form builders, page builder
 * templates). Public ones too, so they are named here; the theme's own types are always filled.
 */
function superstart_plugin_type($post_type) {
	return (bool) preg_match('/^(pronamic_|acfe-|wpcf7|gf_|elementor_|e-landing|ct_template|fl-builder|oxy_|wpforms|frm_|nf_|mc4wp|tablepress|wp_rm_|shop_)/', $post_type);
}

// Public post types only: admin-only types of plugins (forms, ACF Extended, settings) stay empty.
foreach (get_post_types(array('public' => true), 'names') as $post_type) {
	if (in_array($post_type, $skip_types, true) || superstart_plugin_type($post_type)) {
		continue;
	}
	$have = (int) (wp_count_posts($post_type)->publish ?? 0);
	if ($have > 1) {
		continue; // already has content (the default "Hello world" does not count)
	}
	$created[$post_type] = superstart_create_posts($post_type, 6);
	$result['posts'][$post_type] = count($created[$post_type]);
}

// A few pages next to the ones superstart makes in the post step.
$page_titles = array('Over ons', 'Diensten', 'Contact');
$pages = array();
foreach ($page_titles as $title) {
	if (get_page_by_path(sanitize_title($title), OBJECT, 'page')) {
		continue;
	}
	$id = wp_insert_post(array('post_type' => 'page', 'post_status' => 'publish', 'post_title' => $title, 'post_content' => superstart_html(2)));
	if ($id && !is_wp_error($id)) {
		$pages[] = $id;
		$result['pages']++;
	}
}

// ACF after all posts exist, so relationship fields have something to point at.
foreach ($created as $post_type => $ids) {
	foreach ($ids as $id) {
		$result['acf'] += superstart_fill_acf($id, $post_type);
	}
}
foreach ($pages as $id) {
	$result['acf'] += superstart_fill_acf($id, 'page');
}

// Menus: every location the theme registers, when nothing is assigned yet.
$locations = get_nav_menu_locations();
foreach (get_registered_nav_menus() as $location => $label) {
	if (!empty($locations[$location])) {
		continue;
	}
	$menu_id = wp_create_nav_menu('Superstart: ' . $label);
	if (is_wp_error($menu_id)) {
		$menu_id = wp_get_nav_menu_object('Superstart: ' . $label)->term_id ?? 0;
	}
	if (!$menu_id) {
		continue;
	}
	foreach (get_posts(array('post_type' => 'page', 'numberposts' => 6, 'orderby' => 'menu_order title', 'order' => 'ASC', 'fields' => 'ids')) as $page_id) {
		wp_update_nav_menu_item($menu_id, 0, array('menu-item-object' => 'page', 'menu-item-object-id' => $page_id, 'menu-item-type' => 'post_type', 'menu-item-status' => 'publish'));
	}
	foreach (array_keys($created) as $post_type) {
		if (get_post_type_object($post_type)->has_archive) {
			wp_update_nav_menu_item($menu_id, 0, array('menu-item-type' => 'post_type_archive', 'menu-item-object' => $post_type, 'menu-item-title' => get_post_type_object($post_type)->labels->name, 'menu-item-status' => 'publish'));
		}
	}
	$locations[$location] = $menu_id;
	$result['menus']++;
}
set_theme_mod('nav_menu_locations', $locations);

echo wp_json_encode($result) . "\n";

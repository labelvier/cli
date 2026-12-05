<?php
/**
 * Helpers shared by pages.php and content.php, which `labelvier superstart` runs in the wordpress
 * container with `wp eval-file`. Everything here only makes local test data.
 *
 * Faker (nl_NL) is used when its autoloader is loaded (superstart passes --require for the
 * wp-cli-fixtures package, which brings fakerphp/faker); otherwise plain example text.
 */

if (!defined('ABSPATH')) {
	exit(1);
}

if (defined('SUPERSTART_LIB')) {
	return;
}
define('SUPERSTART_LIB', true);

/** A Faker generator, or null. */
function superstart_faker() {
	static $faker = false;
	if ($faker === false) {
		$faker = class_exists('Faker\\Factory') ? Faker\Factory::create('nl_NL') : null;
		if ($faker) {
			$faker->seed(4); // the same site on every fresh run
		}
	}
	return $faker;
}

/** Find a page by slug, create or update it. Returns its id. */
function superstart_page($slug, $title, $content) {
	$existing = get_page_by_path($slug, OBJECT, 'page');
	$data = array(
		'post_type' => 'page',
		'post_status' => 'publish',
		'post_name' => $slug,
		'post_title' => $title,
		'post_content' => $content,
	);
	if ($existing) {
		$data['ID'] = $existing->ID;
		return wp_update_post($data);
	}
	return wp_insert_post($data);
}

/**
 * Local placeholder images, made once with GD and reused: a few colours so lists do not look like
 * one repeated picture. Returns attachment ids (empty without GD).
 */
function superstart_placeholders() {
	static $ids = null;
	if ($ids !== null) {
		return $ids;
	}
	$ids = get_posts(array('post_type' => 'attachment', 'post_status' => 'inherit', 'meta_key' => '_superstart_placeholder', 'numberposts' => -1, 'fields' => 'ids', 'orderby' => 'ID', 'order' => 'ASC'));
	if ($ids || !function_exists('imagecreatetruecolor')) {
		return $ids = array_map('intval', $ids);
	}
	require_once ABSPATH . 'wp-admin/includes/image.php';
	$colours = array(array(226, 101, 94), array(52, 98, 140), array(88, 140, 98), array(214, 165, 60));
	foreach ($colours as $i => $rgb) {
		$img = imagecreatetruecolor(1200, 800);
		imagefill($img, 0, 0, imagecolorallocate($img, $rgb[0], $rgb[1], $rgb[2]));
		imagestring($img, 5, 540, 390, 'Superstart', imagecolorallocate($img, 255, 255, 255));
		ob_start();
		imagejpeg($img, null, 80);
		$bits = wp_upload_bits('superstart-placeholder-' . ($i + 1) . '.jpg', null, ob_get_clean());
		if (!empty($bits['error'])) {
			continue;
		}
		$id = wp_insert_attachment(array('post_mime_type' => 'image/jpeg', 'post_title' => 'Superstart placeholder ' . ($i + 1), 'post_status' => 'inherit'), $bits['file']);
		wp_update_attachment_metadata($id, wp_generate_attachment_metadata($id, $bits['file']));
		update_post_meta($id, '_superstart_placeholder', 1);
		$ids[] = (int) $id;
	}
	return $ids;
}

function superstart_placeholder() {
	$ids = superstart_placeholders();
	if (!$ids) {
		return 0;
	}
	$faker = superstart_faker();
	return $faker ? $faker->randomElement($ids) : $ids[0];
}

function superstart_sentence($words = 4) {
	$faker = superstart_faker();
	return $faker ? rtrim($faker->sentence($words), '.') : 'Voorbeeldtekst';
}

function superstart_text($label) {
	$faker = superstart_faker();
	return $faker ? superstart_sentence(4) : 'Voorbeeld: ' . wp_strip_all_tags($label);
}

function superstart_paragraph() {
	$faker = superstart_faker();
	return $faker ? $faker->paragraph(4) : 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Integer posuere erat a ante venenatis dapibus. Donec ullamcorper nulla non metus auctor fringilla.';
}

function superstart_html($paragraphs = 2) {
	$out = '';
	for ($i = 0; $i < $paragraphs; $i++) {
		$out .= '<p>' . esc_html(superstart_paragraph()) . '</p>';
	}
	return $out;
}

function superstart_first_choice($field) {
	if (!empty($field['default_value'])) {
		return is_array($field['default_value']) ? reset($field['default_value']) : $field['default_value'];
	}
	$keys = array_keys((array) ($field['choices'] ?? array()));
	return $keys ? $keys[0] : '';
}

/** Example value for one ACF field, by type. null means: leave it empty. */
function superstart_value($field) {
	$faker = superstart_faker();
	switch ($field['type']) {
		case 'text':
			return superstart_text($field['label']);
		case 'textarea':
			return superstart_paragraph();
		case 'wysiwyg':
			return '<h3>' . esc_html(superstart_text($field['label'])) . '</h3>' . superstart_html(2);
		case 'number':
		case 'range':
			$min = isset($field['min']) && $field['min'] !== '' ? (int) $field['min'] : 1;
			$max = isset($field['max']) && $field['max'] !== '' ? (int) $field['max'] : max($min, 10);
			return $faker ? $faker->numberBetween($min, $max) : $min;
		case 'email':
			return $faker ? $faker->safeEmail() : 'info@example.com';
		case 'url':
			return 'https://example.com';
		case 'link':
			return array('title' => $faker ? ucfirst($faker->word()) : 'Lees meer', 'url' => 'https://example.com', 'target' => '');
		case 'image':
		case 'file':
			return superstart_placeholder() ?: null;
		case 'gallery':
			$ids = superstart_placeholders();
			return $ids ? $ids : null;
		case 'select':
		case 'radio':
		case 'button_group':
			return superstart_first_choice($field);
		case 'checkbox':
			$choice = superstart_first_choice($field);
			return $choice === '' ? array() : array($choice);
		case 'true_false':
			return 1;
		case 'color_picker':
			return '#e2655e';
		case 'date_picker':
			return $faker ? $faker->dateTimeBetween('-1 month', '+3 months')->format('Ymd') : gmdate('Ymd');
		case 'date_time_picker':
			return $faker ? $faker->dateTimeBetween('-1 month', '+3 months')->format('Y-m-d H:i:s') : gmdate('Y-m-d H:i:s');
		case 'time_picker':
			return '10:00:00';
		case 'post_object':
		case 'page_link':
		case 'relationship':
			$types = !empty($field['post_type']) ? $field['post_type'] : array('post', 'page');
			$ids = get_posts(array('post_type' => $types, 'numberposts' => 3, 'fields' => 'ids', 'orderby' => 'rand'));
			if (!$ids) {
				return null;
			}
			return ($field['type'] === 'relationship' || !empty($field['multiple'])) ? $ids : $ids[0];
		case 'taxonomy':
			$terms = get_terms(array('taxonomy' => $field['taxonomy'], 'hide_empty' => false, 'number' => 3, 'fields' => 'ids'));
			return is_wp_error($terms) || !$terms ? null : $terms;
		case 'user':
			return get_current_user_id() ?: 1;
		case 'repeater':
			$rows = array();
			$count = max(3, (int) ($field['min'] ?? 0));
			for ($i = 0; $i < $count; $i++) {
				$rows[] = superstart_values($field['sub_fields']);
			}
			return $rows;
		case 'group':
			return superstart_values($field['sub_fields']);
		default:
			return null; // forms, oembed, maps, nested flexible content: left empty
	}
}

/** Example values for a list of sub fields, keyed by field key. */
function superstart_values($fields) {
	$values = array();
	foreach ((array) $fields as $field) {
		$value = superstart_value($field);
		if ($value !== null) {
			$values[$field['key']] = $value;
		}
	}
	return $values;
}

/** The variations of one field: values other than its example value. */
function superstart_alternatives($field) {
	switch ($field['type']) {
		case 'select':
		case 'radio':
		case 'button_group':
			$base = superstart_first_choice($field);
			return array_values(array_filter(array_keys((array) ($field['choices'] ?? array())), function ($key) use ($base) {
				return (string) $key !== (string) $base;
			}));
		case 'true_false':
			return array(0);
		case 'image':
			return empty($field['required']) ? array('') : array();
		default:
			return array();
	}
}

/** Flexible content rows: per layout its example row, then (with variations) one row per variation. */
function superstart_rows($field, $variations = true) {
	$rows = array();
	$layouts = 0;
	foreach ((array) $field['layouts'] as $layout) {
		$layouts++;
		$base = superstart_values($layout['sub_fields']);
		$rows[] = array('acf_fc_layout' => $layout['name']) + $base;
		if (!$variations) {
			continue;
		}
		foreach ((array) $layout['sub_fields'] as $sub) {
			foreach (superstart_alternatives($sub) as $alt) {
				$row = $base;
				$row[$sub['key']] = $alt;
				$rows[] = array('acf_fc_layout' => $layout['name']) + $row;
			}
		}
	}
	return array($rows, $layouts);
}

/**
 * Fill the ACF fields of one post. Flexible content gets a few random layouts (the blocks overview
 * shows all of them); everything else its example value. Returns the number of fields filled.
 */
function superstart_fill_acf($post_id, $post_type) {
	if (!function_exists('acf_get_field_groups')) {
		return 0;
	}
	$filled = 0;
	foreach (acf_get_field_groups(array('post_id' => $post_id, 'post_type' => $post_type)) as $group) {
		foreach ((array) acf_get_fields($group) as $field) {
			if ($field['type'] === 'flexible_content') {
				list($rows) = superstart_rows($field, false);
				$faker = superstart_faker();
				if ($faker && count($rows) > 3) {
					$rows = $faker->randomElements($rows, 3);
				}
				$value = $rows;
			} else {
				$value = superstart_value($field);
			}
			if ($value !== null && $value !== array()) {
				update_field($field['key'], $value, $post_id);
				$filled++;
			}
		}
	}
	return $filled;
}
